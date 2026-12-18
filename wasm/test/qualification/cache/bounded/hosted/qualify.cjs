'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout:sleep } = require('node:timers/promises');
const { build,digest,roles } = require('./build.cjs');
const { hash,sha,root } = require('../../hosted/build.cjs');
const { invoke } = require('../../hosted/hosted.cjs');
const { call } = require('../../hosted/matrix.cjs');
const { list,empty } = require('../../hosted/receipts.cjs');
const { candidateIdentity } = require(path.join(root,'scripts/release-feature-acceptance.cjs'));
const { schedule } = require('./schedule.cjs');
const { probePins,verify } = require('./verify.cjs');
const { audit,receipts,validate } = require('./audit.cjs');

function deployments(state,config,budget,phase) {
  assert.equal(state.receipt,digest);
  const files = { ...config.files, ...config.versions[budget] };
  assert.deepEqual(Object.keys(files).sort(),[...Object.keys(roles),'origin','driver'].sort());
  const result = {};
  for (const [key,artifact] of Object.entries(files)) {
    const row = state.services[key];
    assert(row[phase] && row.activated);
    assert.equal(row.version, budget===1000 && roles[key] ? 2 : 1);
    assert.equal(row.wasmSha256,artifact.sha256);
    assert.equal(sha(artifact.file),artifact.sha256);
    const {version,filesHash,wasmSha256,packageSha512} = row;
    result[roles[key]||key] = { service:hash(row.id),version,filesHash,wasmSha256,packageSha512 };
  }
  return result;
}

async function waitForHelpers(config,state) {
  for (let i=0;;i++) {
    assert(i<30,'Propagation timeout');
    try {
      const r = await call('https://'+state.services.origin.domain,'ready');
      if (r.status===200 && r.bytes.toString()==='bound-05' && await invoke(config,state,{remove:[]})===0) break;
    } catch { /* No measured request is retried. */ }
    await sleep(3000);
  }
}
async function hosted(config,state,tests,save,validate,interval=1100) {
  let failures = 0;
  for (const t of tests) {
    const start = Date.now();
    let row;
    try {
      row = validate(t,await invoke(config,state,t));
      failures = row.failure ? failures+1 : 0;
    } catch { row = { ...t,failure:'driver' }; failures++; }
    save(row);
    const denied = t.mode==='4028' ? row.cold?.[1] : t.mode==='cancel' ? row.cold?.[0] : null;
    if (failures>=3 || denied && (denied.status===200 || ['match','other'].includes(denied.answer))) break;
    await sleep(Math.max(0,interval-(Date.now()-start)));
  }
  await sleep(3000);
}

async function main(mode,bundle,output,isolate=false) {
  const suite = isolate==='matrix' ? require('./matrix/audit.cjs') :
    isolate ? require('./isolation/audit.cjs') :
    {audit,validate,probePins,plan:budget=>schedule(budget)};
  assert(['rehearse','qa','measure','retire'].includes(mode));
  process.umask(0o077);
  const local = mode==='rehearse', dir = path.resolve(output);
  const file = name=>path.join(dir,name+'.json');
  const read = name=>JSON.parse(fs.readFileSync(file(name)));
  const save = (name,data)=>{
    fs.writeFileSync(file(name)+'.tmp',JSON.stringify(data,null,2)+'\n');
    fs.renameSync(file(name)+'.tmp',file(name));
  };
  const control = command=>execFileSync('python3',[path.resolve(__dirname,'../../hosted/control.py'),command,dir],
    {stdio:['ignore','ignore','pipe'],maxBuffer:1024*1024});
  if (!local) assert(process.env.FASTLY_API_TOKEN,'Missing QA credential');
  const state = ()=>read('resources');
  async function retire() {
    const current = state();
    assert.equal(current.receipt,digest);
    if (current.services.driver?.before && !current.services.driver.deleted) {
      try { await empty(read('private'),current); }
      catch { console.error('Reconciling outstanding items via control plane'); }
    }
    control('retire');
    const final = state();
    const deleted = Object.values(final.services).every(row=>row.deleted &&
      (row.absent===404 || Number.isFinite(Date.parse(row.absent))));
    const kvDeleted = !final.kv || (final.empty && final.kvAbsent===404);
    save('teardown',{deleted,services:Object.keys(final.services).length,kvDeleted,
      empty:!!final.empty,storeStatus:final.kvAbsent});
    assert(deleted && kvDeleted);
    fs.rmSync(file('private'),{force:true});
  }
  if (mode==='retire') return retire();
  const candidate = candidateIdentity(root);
  const staged = mode==='measure';
  if (!staged) fs.mkdirSync(dir,{mode:0o700});
  assert(fs.realpathSync(dir)!==root && !fs.realpathSync(dir).startsWith(root+path.sep));
  assert(!isolate || !staged,'Start isolation with fresh resources');
  const config = staged ? read('private') : build(bundle,dir,isolate);
  if (staged) {
    assert.equal(state().receipt,digest);
    assert(!fs.existsSync(file('identity')) && !fs.existsSync(path.join(dir,'attempts-2000.jsonl')));
    const receipt = require('../verify.cjs')(bundle,digest);
    assert.deepEqual(config.source,receipt.candidate);
    for (const budget of [2000,1000]) for (const [role,kind] of Object.entries(roles)) {
      const input = config.versions[budget][role];
      assert.equal(sha(input.file),input.sha256);
      if (kind!=='probe') assert.equal(input.sha256,receipt.artifacts.find(a=>a.id===kind+'-'+budget).sha256);
    }
    deployments(state(),config,2000,'before');
  }
  const artifacts = {};
  for (const budget of [2000,1000]) {
    artifacts[budget] = Object.fromEntries(Object.entries(config.versions[budget]).map(([role,{sha256,sourceSha256}])=>
      [roles[role],{sha256,sourceSha256}]));
  }
  for (const budget of [2000,1000]) assert.deepEqual(artifacts[budget].probe,suite.probePins[budget]);
  save('identity',{digest,candidate,artifacts,source:config.source,
    helpers:{driver:config.files.driver.sha256,origin:config.files.origin.sha256}});
  const verdicts = [];
  try {
    if (!local && !staged) { save('private',config); control('deploy'); }
    for (const budget of [2000,1000]) {
      const records = [];
      const tests = suite.plan(budget,records);
      const append = row=>{
        fs.appendFileSync(path.join(dir,'attempts-'+budget+'.jsonl'),JSON.stringify(row)+'\n');
        records.push(row);
        console.log(budget,row.id,row.kind,row.mode,row.failure||'recorded');
      };
      let logs,switchRows;
      if (local) {
        logs = receipts(await require('./local.cjs')(config,budget,tests,(t,r)=>append(suite.validate(t,r)),suite.experiment));
      } else {
        if (budget===1000) control('stress');
        if (!staged || budget!==2000) control('before');
        const before = deployments(state(),config,budget,'before');
        save('before-'+budget,before);
        if (suite.checkSwitch && budget===1000) await sleep(60000);
        // The driver itself needs propagation before it can measure any
        // application readiness. Keep transport checks out of scored bursts.
        await waitForHelpers(config,state());
        if (suite.readiness) await suite.readiness.ready(state(),rows=>save('readiness-'+budget,rows),config,budget);
        if (suite.checkSwitch && budget===1000) {
          switchRows=[];
          await hosted(config,state(),suite.experiment.preflight,row=>{
            switchRows.push(row);
            save('switch-1000',switchRows);
          },suite.validate,1500);
          suite.checkSwitch(switchRows);
          console.log('Verified stress expiry, refill and hit on distinct preflight keys');
        }
        await hosted(config,state(),tests,append,suite.validate,suite.checkSwitch?1500:1100);
        const snapshot = async ()=>(await list(state())).sort();
        const first = await snapshot();
        if (suite.activations) suite.activations(budget,records,first);
        logs = receipts(first);
        save('receipts-'+budget,logs);
        control('after');
        const after = deployments(state(),config,budget,'after');
        save('after-'+budget,after);
        assert.deepEqual(after,before);
        const second = await snapshot();
        const pins = [first,second].map(rows=>({count:rows.length,sha256:hash(JSON.stringify(rows))}));
        save('snapshots-'+budget,pins);
        assert.deepEqual(pins[0],pins[1],'Strong snapshots differ');
      }
      save('receipts-'+budget,logs);
      const measured = switchRows ? suite.checkSwitch(switchRows,logs) : logs;
      const report = suite.audit(budget,records,measured,local);
      save('report-'+budget,report);
      verdicts.push(report.verdict);
      console.log(budget,report.verdict,report.attempts,'trials',report.totals.n,'responses');
      if (!local) {
        if (records.length!==report.trials.length || report.trials.some(t=>t.issues.includes('possible-exposure'))) break;
        await empty(config,state());
      }
    }
    assert.deepEqual(candidateIdentity(root),candidate);
    require('../verify.cjs')(bundle,digest);
  } finally {
    if (!local && fs.existsSync(file('resources'))) await retire();
  }
  if (verdicts.length===2) verify(dir,bundle,local,isolate);
  if (verdicts.length!==2 || verdicts.includes('blocked')) {
    console.error('Qualification blocked. Inspect the per-scenario evidence.');
    process.exitCode=1;
  }
}
if (require.main===module) main(...process.argv.slice(2,5)).catch(e=>{
  console.error('Qualification incomplete',e.name,e.code||'',e.status||'');
  process.exitCode=1;
});
module.exports = { deployments,main };
