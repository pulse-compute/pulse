// Run the unchanged Native binaries and the separate timing probe against
// a deterministic cost model. Applied only to awaited origin state I/O.
'use strict';
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const fs=require('node:fs'),path=require('node:path');
const base=path.resolve(__dirname,'..');
const {plan,audit,experiment,validate,probePins}=require(base+'/isolation/audit.cjs');
const {roles,digest}=require(base+'/build.cjs');
const {sha}=require(base+'/../../hosted/build.cjs');
const {receipts}=require(base+'/audit.cjs');
const {ledger}=require(base+'/verify.cjs');
const local=require(base+'/local.cjs');
const ms=140;
async function origin(req,store,...args) {
  const model={
    async get(k) { const v=await store.get(k); await sleep(ms); return v; },
    async put(k,v) {
      if (/^s!\d{4}!held$/.test(k)) await sleep(ms);
      return store.put(k,v);
    }
  };
  return experiment.origin(req,model,...args);
}
async function run(candidate,compiled,dir) {
  const receipt=require(base+'/../verify.cjs')(candidate,digest);
  fs.mkdirSync(dir,{mode:0o700});
  const save=(name,v)=>fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(v,null,2)+'\n');
  const config={versions:{},access:require('node:crypto').randomBytes(24).toString('hex')};
  const artifacts={};
  for (const budget of [2000,1000]) {
    config.versions[budget]={};
    artifacts[budget]={};
    for (const [role,kind] of Object.entries(roles)) {
      const probe=kind==='probe', a=probe?probePins[budget]:receipt.artifacts.find(r=>r.id===kind+'-'+budget);
      const file=probe?path.join(compiled,'probe-'+budget+'.ts.wasm'):path.join(candidate,a.file);
      assert.equal(sha(file),a.sha256);
      config.versions[budget][role]={file};
      artifacts[budget][kind]=a.sha256;
    }
  }
  save('model',{name:'local-injected-latency',originStateMs:ms,digest,artifacts});
  for (const budget of [2000,1000]) {
    const rows=[];
    const keys=await local(config,budget,plan(budget,rows),(t,r)=>{
      const row=validate(t,r);
      rows.push(row);
      fs.appendFileSync(path.join(dir,'attempts-'+budget+'.jsonl'),JSON.stringify(row)+'\n');
      console.log(budget,t.id,t.mode,row.cold[0].status);
    },{trial:experiment.trial,origin});
    const events=receipts(keys);
    ledger(events,true);
    save('receipts-'+budget,events);
    const result=audit(budget,rows,events,true);
    save('report-'+budget,{...result,lane:'local-injected-latency',originStateMs:ms});
    console.log(budget,result.verdict,rows.length,'trials',result.totals.n,'requests');
  }
}
function replay(candidate,dir) {
  const read=name=>JSON.parse(fs.readFileSync(path.join(dir,name+'.json')));
  const receipt=require(base+'/../verify.cjs')(candidate,digest);
  const meta=read('model');
  assert.equal(meta.name,'local-injected-latency');
  assert.equal(meta.originStateMs,ms);
  assert.equal(meta.digest,digest);
  for (const b of [2000,1000]) {
    for (const kind of Object.values(roles)) {
      const expected=kind==='probe'?probePins[b]:receipt.artifacts.find(r=>r.id===kind+'-'+b);
      assert.equal(meta.artifacts[b][kind],expected.sha256);
    }
    const rows=fs.readFileSync(path.join(dir,'attempts-'+b+'.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(rows.length,[...plan(b,rows)].length);
    const events=read('receipts-'+b);
    ledger(events,true);
    const result=audit(b,rows,events,true);
    assert.deepEqual(read('report-'+b),{...result,lane:meta.name,originStateMs:ms});
    console.log(meta.name,b,result.verdict,rows.length,'trials',result.totals.n,'requests');
  }
}
process.umask(0o077);
const [mode,...args]=process.argv.slice(2);
if (mode==='verify') replay(...args);
else {
  assert.equal(mode,'run');
  run(...args).then(()=>replay(args[0],args[2])).catch(e=>{
    console.error('Incomplete model run',e.name,e.code||'');
    process.exitCode=1;
  });
}
