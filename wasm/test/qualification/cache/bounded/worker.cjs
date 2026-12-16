'use strict';
// This file and its helpers execute in the isolated npm consumer.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { wait, names, pins, variants, budgets, config, source, entry, access } = require('./cases.cjs');
const { signatures, order } = require('./signatures.cjs');
const { hostExtensions } = require('@pulse-compute/wasm-contracts/provider/toolchain');
const { compileCanonicalProject } = require('@pulse-compute/wasm-compiler/canonical-project-compiler');
const { buildCanonicalNativePlan } = require('@pulse-compute/wasm-compiler/canonical-native-plan');
const platform = require('./node_modules/@pulse-compute/provider-fastly/src/build/native-platform-capabilities');
const cli = path.resolve('node_modules/@pulse-compute/cli');
const { parseCapsule } = require(cli + '/src/internal/report/capsule');
const { parseComparison } = require(cli + '/src/internal/report/comparison');
const out = path.resolve(process.argv[2]);
const hash = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
const evidence = [], artifacts = [];
const file = name => path.join(out, name);
const read = name => fs.readFileSync(file(name));
const engine = 'f36b911a9ffd2c85816d62f5a56d347e40530f9b62cbeaa9bac128bc2eeb1c32';

function pulse(...args) {
  const r = spawnSync(process.execPath, [cli + '/bin/pulse.js', ...args, '--json'],
    { encoding: 'utf8', timeout: 90000, maxBuffer: 16*1024*1024 });
  assert.equal(r.status, 0, args[0] + ' failed: ' + r.stderr);
  evidence.push(r.stdout, r.stderr);
  return r.stdout;
}

function audit(kind, id, terminal = false) {
  const prefix = (terminal ? 'terminal/' : '') + id;
  const binary = prefix + '.wasm', report = prefix + '.report.json';
  const bytes = read(binary), raw = read(report);
  const capsule = parseCapsule(raw.toString());
  const imports = signatures(kind, bytes);
  const matches = c => assert.equal(c.artifacts.find(a => a.id === c.context.primaryArtifactId).sha256, hash(bytes));
  matches(capsule);
  const grip = ['fanout', 'websocket'].includes(kind);
  const count = grip || kind === 'sensor' ? 1 : variants.includes(kind) ? 3 : 0;
  assert.equal(capsule.hostContributions.length, count);
  assert.equal(capsule.hostUseSites.length, count);
  assert.equal(capsule.hostAudits.length, count ? 1 : 0);
  if (count) {
    const [audit] = capsule.hostAudits;
    assert.deepEqual(order(audit.observedImports), imports);
    assert.equal(audit.runtimeObservationCoverage.status, 'unavailable');
    assert.equal(audit.returningGrantSha256, ['sensor', 'bounded'].includes(kind) ? pins[kind] : undefined);
    for (const row of capsule.hostContributions) {
      assert.equal(row.package, grip ? '@pulse-compute/grip' : names[kind]);
      assert.equal(row.service, grip ? 'terminal-request-backend.v1' : 'returning.v1');
      assert.equal(row.packageVersion, require(path.resolve('node_modules', row.package, 'package.json')).version);
    }
  }
  if (!terminal) {
    const current = parseCapsule(pulse('report'));
    matches(current);
    for (const key of ['hostContributions', 'hostUseSites', 'hostAudits']) assert.deepEqual(current[key], capsule[key]);
  }
  if (pins[kind]) {
    const manifest = JSON.parse(fs.readFileSync('out/fastly-native-manifest.json'));
    const { importPolicy, finalWasmSha256 } = manifest.hostExtensions;
    assert.equal(finalWasmSha256, hash(bytes));
    assert.equal(hostExtensions.returning.grant(importPolicy.contributions), pins[kind]);
    const waits = importPolicy.contributions.flatMap(row => row.definition?.wait || []);
    assert.deepEqual(waits, kind === 'sync' ? [] : [wait]);
    if (waits.length) assert.throws(() => hostExtensions.auditWasm(bytes, importPolicy), { code: 'PULSE_HOST_EXTENSION_TARGET' });
    hostExtensions.auditWasm(bytes, importPolicy, { returningWait: 'bounded-wait.v1' });
  }
  artifacts.push({ id, file: binary, bytes: bytes.length, sha256: hash(bytes), report, reportSha256: hash(raw),
    importsSha256: hash(JSON.stringify(imports)), importCount: imports.length, grant: pins[kind] || null,
    evidenceHash: capsule.evidenceHash.value });
}

function unusedPlan() {
  const root = process.cwd(), app = path.resolve('app.ts');
  fs.writeFileSync(app, source('absent'));
  const plan = buildCanonicalNativePlan(compileCanonicalProject(app, { rootDir: root, workspaceRoot: root, strict: true, requireAsync: true }));
  const emit = realizationArtifacts => platform.compileFastlyNativePlatformCapabilitiesPlan(plan,
    { cwd: root, requirePlatformCapability: false, realizationArtifacts }).wasm;
  const baseline = emit([]);
  for (const [kind, name] of Object.entries(names)) {
    const { contribution } = require(path.resolve('node_modules', name, 'builder.cjs'));
    assert.deepEqual(emit((kind === 'sensor' ? ['observe'] : ['lookup','fill','cancel']).map(contribution)), baseline);
  }
  return { identical: true, sha256: hash(baseline), bytes: baseline.length };
}

function replay() {
  const compare = (a,b) => parseComparison(pulse('compare', file(a.report), file(b.report)));
  for (const a of artifacts) {
    const replay = parseCapsule(pulse('report', '--artifact', file(a.report)));
    assert.equal(replay.evidenceHash.value, a.evidenceHash);
    assert.equal(compare(a,a).sections.length, 0);
  }
  const find = id => artifacts.find(a => a.id === id);
  const plain = ['absent','unused','bare','unused-bounded'].map(find);
  for (const key of ['bytes','importsSha256']) assert.equal(new Set(plain.map(a => a[key])).size, 1);
  for (const id of ['sensor','fanout','websocket', ...budgets.map(ms => 'sync-' + ms)]) {
    const diff = compare(plain[0], find(id));
    for (const key of ['hostContributions','hostUseSites','hostAudits'])
      assert(diff.sections.some(s => s.collection === key && s.changes.some(c => c.status === 'added')));
  }
  for (const ms of budgets) {
    const diff = compare(find('sync-' + ms), find('bounded-' + ms));
    for (const key of ['hostContributions','hostAudits']) assert(diff.sections.some(s => s.collection === key && s.changes.length));
    assert(JSON.stringify(diff).includes(pins.bounded));
  }
}

async function main() {
  assert.equal(hash(fs.readFileSync(process.env.PULSE_VICEROY_BIN)), engine);
  const pkg = require('./package.json');
  for (const name of Object.values(names)) pkg.dependencies[name] = require(path.resolve('node_modules', name, 'package.json')).version;
  fs.writeFileSync('package.json', JSON.stringify(pkg));
  fs.mkdirSync('.pulse', { recursive: true });
  for (const id of ['absent','unused','fanout','websocket']) audit(id,id,true);
  function build(kind, id, budget) {
    fs.rmSync('out', { recursive: true, force: true });
    fs.writeFileSync('.pulse/config.ts', config(kind,budget));
    fs.writeFileSync('app.ts', source(kind));
    assert.equal(JSON.parse(pulse('build')).status, 'built');
    fs.copyFileSync('out/bin/main.wasm', file(id + '.wasm'));
    fs.copyFileSync('out/pulse-report-inventory.json', file(id + '.report.json'));
    audit(kind,id);
  }
  // A synchronous grant must never opt a consumer into bounded readiness.
  fs.writeFileSync('.pulse/config.ts', config('bounded', 2000, pins.sync));
  fs.writeFileSync('app.ts', source('bounded'));
  const rejected = spawnSync(process.execPath, [cli + '/bin/pulse.js', 'build', '--json'], { encoding: 'utf8', timeout: 90000 });
  assert.equal(rejected.status, 3);
  assert.equal(JSON.parse(rejected.stderr).error.code, 'PULSE_HOST_EXTENSION_BINDING');
  assert(!fs.existsSync('out/bin/main.wasm'));
  for (const ms of budgets) for (const kind of [...variants, 'live', 'prepared']) build(kind, kind + '-' + ms, ms);
  build('sensor','sensor',2000);
  build('absent','bare');
  build('unused','unused-bounded');
  const samePlan = unusedPlan();
  fs.rmSync('out', { recursive: true });
  fs.rmSync('app.ts');
  fs.rmSync('.pulse', { recursive: true });
  replay();
  const injected = require('./injected.cjs')(read);
  const privateValues = new Set([entry, access, 'pulse:ct1:']);
  const { exercise, access: credential } = require('./local.cjs');
  privateValues.add(credential);
  const launcher = require('@pulse-compute/provider-fastly/testing/fastly-cli').inspectFastlyComputeLauncher({
    viceroyBinary: process.env.PULSE_VICEROY_BIN, required: true
  });
  const controls = [];
  for (const budget of budgets) for (const kind of ['live','prepared']) {
    const record = await exercise(kind, file(kind + '-' + budget + '.wasm'), launcher, privateValues);
    controls.push({ budget, ...record });
  }
  const local = await require('./replay.cjs')(out, privateValues, launcher);
  const results = { engine, wait, artifacts, samePlan, injected, local, controls, wrongGrantRejected: true };
  for (const a of artifacts) assert.equal(hash(read(a.file)), a.sha256);
  for (const data of [...evidence, JSON.stringify(results), ...artifacts.flatMap(a => [read(a.file),read(a.report)])])
    for (const secret of privateValues) assert(!data.includes(secret), 'Private data in evidence');
  console.log(JSON.stringify(results));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
