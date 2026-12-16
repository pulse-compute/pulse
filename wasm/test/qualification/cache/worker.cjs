'use strict';
// Runs from a disposable consumer. Nothing in this process imports the checkout.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const hash = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
const {route,config,names,pins} = require('./routes.cjs');
const {local} = require('./local.cjs');
const cleanup = require('./cleanup.cjs');
const root = fs.realpathSync('.');
const out = path.resolve(process.argv[2]);
const cli = path.resolve('node_modules/@pulse-compute/cli');
const {parseCapsule} = require(cli+'/src/internal/report/capsule');
const {parseComparison} = require(cli+'/src/internal/report/comparison');
const {hostExtensions} = require('@pulse-compute/wasm-contracts/provider/toolchain');
const {compileCanonicalProject} = require('@pulse-compute/wasm-compiler/canonical-project-compiler');
const {buildCanonicalNativePlan} = require('@pulse-compute/wasm-compiler/canonical-native-plan');
const platform = require('./node_modules/@pulse-compute/provider-fastly/src/build/native-platform-capabilities.js');
const engine = 'f36b911a9ffd2c85816d62f5a56d347e40530f9b62cbeaa9bac128bc2eeb1c32';
const artifacts = [], evidence = [], traces = {};
const output = file => path.join(out,file);
const read = file => fs.readFileSync(output(file));
const ordinary = "export default async function handler(ctx){return ctx.text('ordinary response');}";
const {signatures, order} = require('./signatures.cjs');
function pulse(...args) {
  const r = spawnSync(process.execPath,[cli+'/bin/pulse.js',...args,'--json'],
    {encoding:'utf8',timeout:90000,maxBuffer:16*1024*1024});
  assert.equal(r.status,0,args[0]+' failed: '+r.stderr);
  evidence.push(r.stdout,r.stderr);
  return r.stdout;
}

function audit(id,prefix='') {
  const file = prefix+id+'.wasm', report = prefix+id+'.report.json';
  const wasm = read(file), reportBytes = read(report);
  const capsule = parseCapsule(reportBytes.toString());
  const imports = signatures(id,wasm);
  assert.equal(capsule.artifacts.find(a=>a.id===capsule.context.primaryArtifactId).sha256,hash(wasm));
  const count = pins[id]?2:['fanout','websocket'].includes(id)?1:0;
  assert.equal(capsule.hostContributions.length,count);
  assert.equal(capsule.hostUseSites.length,count);
  assert.equal(capsule.hostAudits.length,count?1:0);
  if (count) {
    assert.deepEqual(order(capsule.hostAudits[0].observedImports),imports);
    assert.equal(capsule.hostAudits[0].runtimeObservationCoverage.status,'unavailable');
    for (const c of capsule.hostContributions) {
      assert.equal(c.package,names[id] || '@pulse-compute/grip');
      assert.equal(c.service,pins[id]?'returning.v1':'terminal-request-backend.v1');
      assert.equal(c.packageVersion,require(path.resolve('node_modules',c.package,'package.json')).version);
    }
  }
  if (pins[id]) {
    const manifest = JSON.parse(fs.readFileSync('out/fastly-native-manifest.json'));
    const {importPolicy,finalWasmSha256} = manifest.hostExtensions;
    assert.equal(hash(wasm),finalWasmSha256);
    assert.equal(hostExtensions.returning.grant(importPolicy.contributions),pins[id]);
    hostExtensions.auditWasm(wasm,importPolicy);
    traces[id] = cleanup(id,wasm);
  }
  artifacts.push({id,file,bytes:wasm.length,sha256:hash(wasm),importCount:imports.length,
    importsSha256:hash(JSON.stringify(imports)),report,reportSha256:hash(reportBytes),evidenceHash:capsule.evidenceHash.value});
}

function unusedPlan() {
  const app = path.resolve('app.ts');
  fs.writeFileSync(app,ordinary);
  const compiled = compileCanonicalProject(app,{rootDir:root,workspaceRoot:root,strict:true,requireAsync:true});
  const plan = buildCanonicalNativePlan(compiled);
  const emit = realizationArtifacts=>platform.compileFastlyNativePlatformCapabilitiesPlan(plan,
    {cwd:root,requirePlatformCapability:false,realizationArtifacts}).wasm;
  const baseline = emit([]);
  for (const name of Object.values(names)) {
    const builder = require(path.resolve('node_modules',name,'builder.cjs'));
    const extra = ['lookup','fill'].map(builder.contribution);
    assert.deepEqual(emit(extra),baseline);
  }
  return {bytes:baseline.length,sha256:hash(baseline),identical:true};
}

async function main() {
  assert.equal(hash(fs.readFileSync(process.env.PULSE_VICEROY_BIN)),engine);
  const pkg = require('./package.json');
  for (const name of Object.values(names)) pkg.dependencies[name] = '37.4.2';
  fs.writeFileSync('package.json',JSON.stringify(pkg));
  fs.mkdirSync('.pulse',{recursive:true});
  for (const id of ['fanout','websocket','absent','unused']) audit(id,'terminal/');
  for (const id of ['transaction','simple','live','prepared','unused-cache','bare']) {
    fs.rmSync('out',{recursive:true,force:true});
    fs.writeFileSync('.pulse/config.ts',config(id));
    const unused = "import {lookup} from '@outside/cache-fixture';";
    fs.writeFileSync('app.ts',id==='bare'?ordinary:id==='unused-cache'?unused+ordinary:route(id));
    assert.equal(JSON.parse(pulse('build')).status,'built');
    const current = parseCapsule(pulse('report'));
    fs.copyFileSync('out/bin/main.wasm',output(id+'.wasm'));
    fs.copyFileSync('out/pulse-report-inventory.json',output(id+'.report.json'));
    audit(id);
    const retained = parseCapsule(read(id+'.report.json').toString());
    assert.equal(current.artifacts.find(a=>a.id===current.context.primaryArtifactId).sha256,artifacts.at(-1).sha256);
    for (const rows of ['hostContributions','hostUseSites','hostAudits']) assert.deepEqual(current[rows],retained[rows]);
  }
  const samePlan = unusedPlan();
  const controls = artifacts.filter(a=>['absent','unused','unused-cache','bare'].includes(a.id));
  assert.equal(new Set(controls.map(a=>a.bytes)).size,1);
  assert.equal(new Set(controls.map(a=>a.importsSha256)).size,1);
  fs.rmSync('out',{recursive:true,force:true});
  fs.rmSync('app.ts');
  fs.rmSync('.pulse',{recursive:true});
  const compare = (a,b)=>parseComparison(pulse('compare',output(a.report),output(b.report)));
  for (const a of artifacts) {
    const replay = parseCapsule(pulse('report','--artifact',output(a.report)));
    assert.equal(replay.evidenceHash.value,a.evidenceHash);
    assert.equal(compare(a,a).sections.length,0);
    if (pins[a.id] || ['fanout','websocket'].includes(a.id)) {
      const diff = compare(controls[0],a);
      for (const name of ['hostContributions','hostUseSites','hostAudits'])
        assert(diff.sections.some(s=>s.collection===name && s.changes.some(c=>c.status==='added')));
    }
  }
  const privateValues = new Set();
  const matrix = await local(out,privateValues);
  for (const a of artifacts) assert.equal(hash(read(a.file)),a.sha256);
  const result = {engine:{version:'0.22.0',sha256:engine},artifacts,samePlan,traces,matrix,redaction:'passed'};
  for (const bytes of [...evidence,JSON.stringify(result),...artifacts.flatMap(a=>[read(a.report),read(a.file)])])
    for (const value of privateValues) assert(!bytes.includes(value),'Private canary in evidence');
  console.log(JSON.stringify(result));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
