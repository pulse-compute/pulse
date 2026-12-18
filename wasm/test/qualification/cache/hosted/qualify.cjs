'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {setTimeout:sleep} = require('node:timers/promises');
const {build,root} = require('./build.cjs');
const {run,invoke,schedule} = require('./hosted.cjs');
const {events,list,empty} = require('./receipts.cjs');
const {summary} = require('./summary.cjs');
const {call} = require('./matrix.cjs');

async function main(mode,bundle,output) {
  process.umask(0o077);
  assert(['rehearse','qa','retire'].includes(mode));
  const dir=path.resolve(output);
  const file=name=>path.join(dir,name+'.json');
  const read=name=>JSON.parse(fs.readFileSync(file(name)));
  const save=(name,data)=>fs.writeFileSync(file(name),JSON.stringify(data,null,2)+'\n');
  const control=op=>execFileSync('python3',[path.join(__dirname,'control.py'),op,dir],{stdio:'inherit'});
  if (mode!=='rehearse') assert(process.env.FASTLY_API_TOKEN,'Missing private QA credential');
  async function retire() {
    const state=read('resources');
    if (state.services.driver?.before && !state.services.driver.deleted) {
      // Batch deletion first. The control plane independently checks for
      // remaining keys and verified absence even after a partial run.
      try { await empty(read('private'),state); }
      catch { console.error('Driver drain incomplete. Reconciling through management API.'); }
    }
    control('retire');
    const final=read('resources');
    assert(Object.values(final.services).every(s=>s.deleted &&
      (s.absent===404 || Number.isFinite(Date.parse(s.absent)))));
    if (state.kv) assert(final.empty && final.kvAbsent===404);
    fs.rmSync(file('private'),{force:true});
  }
  if (mode==='retire') return retire();
  fs.mkdirSync(dir,{mode:0o700});
  assert(!fs.realpathSync(dir).startsWith(root+path.sep));
  const config=build(bundle,dir);
  if (mode==='rehearse') {
    const report={lane:'local',digest:config.digest,cases:[]};
    const write=()=>save('rehearsal',report);
    await require('./local.cjs').rehearse(config,report,write);
    assert.equal(report.cases.length,128);
    assert(report.cases.every(r=>r.issues.length===0));
    return;
  }
  save('private',config);
  try {
    control('deploy');
    control('before');
    const state=read('resources');
    // Activation and data-plane propagation are separate. Probe readiness
    // without mutating the test keys or counting probes in the sample.
    for (let attempt=0;;attempt++) {
      assert(attempt<30,'QA service propagation timeout');
      try {
        const ready=await call('https://'+state.services.origin.domain,'ready');
        if (ready.status===200 && ready.bytes.toString()==='origin-04b' &&
          await invoke(config,state,{remove:[]})===0) break;
      } catch { /* Readiness only. No measurement retry. */ }
      await sleep(3000);
    }
    const report=await run(dir,config,state);
    await sleep(3000);
    const logs=events(await list(state));
    save('receipts',logs);
    control('after');
    const again=events(await list(state));
    assert.deepEqual(logs,again,'Origin receipts changed');
    const stats=summary(report,logs);
    save('summary',stats);
    assert.equal(stats.completed,schedule().length);
    assert.equal(stats.qualification,'observed','Qualification failed. Retain the redacted evidence.');
  } finally {
    if (fs.existsSync(file('resources'))) await retire();
  }
}
main(...process.argv.slice(2)).catch(e=>{console.error(e.name,e.message);process.exitCode=1;});
