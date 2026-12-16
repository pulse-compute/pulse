'use strict';
// Deterministic qualification guards. No token, network, Wasm or KV required.
const assert = require('node:assert/strict');
const {analyze,validate,receipts,audit,shape} = require('./audit.cjs');
const {schedule} = require('./schedule.cjs');
const {snapshots,packages,ledger,teardown} = require('./verify.cjs');

const ms = 1000000;
const plan = schedule(2000);
for (const budget of [1000,2000]) {
  const cases = schedule(budget);
  assert.equal(new Set(cases.map(t=>t.id)).size,170);
  assert.equal(cases.flatMap(t=>Object.values(shape(t))).reduce((a,b)=>a+b),1805);
  for (const mode of ['prompt','slow']) {
    assert.deepEqual(cases.filter(t=>t.mode===mode).map(t=>t.kind),
      Array.from({length:5},()=>['sync','bounded','probe','probe','bounded','sync']).flat());
  }
}
function sample(index,label='hit') {
  return {index,label,status:200,answer:'match',bytes:63,ms:90,offset:0,pop:'DEN',
    trace:[1,2,0,3,148,40,41,2,43,44,80,0,0].map((v,i)=>[2,4,7,11,12].includes(i)?v:v*ms)};
}
const rev = plan.find(t=>t.kind==='probe' && t.mode==='4028');
function overlap() {
  const denied = {...sample(1,null),status:403,answer:'denied',bytes:6};
  denied.trace[11] = 1;
  const row = {...rev,edge:'DEN',cold:[sample(0,'filled'),denied,sample(2)],warm:[sample(13)],recovery:[]};
  const events = [];
  const add = (op,client)=>events.push({op,client,site:'DEN'});
  for (const who of ['00','01','02','13']) for (const op of ['current','verify']) add(op,who);
  for (const op of ['pending','ack','denial']) add(op,'01');
  add('released','xx');
  add('value','xx');
  return [row,events];
}
function check(issue,change) {
  const [r,e] = overlap();
  change(r.cold[1],e,r);
  const observed = analyze(validate(rev,r),e,false);
  assert(observed.issues.includes(issue),issue);
  assert.equal(observed.verdict,issue.startsWith('unconfirmed-')?'inconclusive':'fail');
}
assert.equal(analyze(...overlap(),false).verdict,'pass');
check('unconfirmed-overlap',s=>s.trace[2]=1);
check('unconfirmed-overlap',s=>s.trace[11]=0);
check('unconfirmed-overlap',s=>s.trace[10]=151*ms);
check('unconfirmed-overlap',(_,e)=>e.splice(e.findIndex(r=>r.op==='released'),1));
check('unconfirmed-mixed',s=>s.pop='SJC');
check('unconfirmed-placement',s=>s.pop=null);
check('unconfirmed-trace',s=>s.trace=null);
check('allowance',s=>s.trace[4]++);
check('cleanup',s=>s.trace[12]=1);
check('read-count',(_,e)=>e.push({...e.at(-1)}));
check('possible-exposure',s=>Object.assign(s,{status:200,answer:'match',label:'hit'}));
check('deadline',s=>{s.trace[9]=2000*ms;s.trace[10]=2000*ms;});
check('late-transfer',s=>s.trace.splice(5,6,151*ms,152*ms,2,153*ms,154*ms,155*ms));
check('wake-lag',s=>s.trace.splice(5,6,176*ms+1,177*ms,2,178*ms,179*ms,180*ms));
const [row,events] = overlap();
row.cold[1].trace.splice(5,6,176*ms,177*ms,2,178*ms,179*ms,180*ms);
assert(!analyze(row,events,false).issues.includes('wake-lag'));
row.cold[1].trace = [1800*ms,-1,-1,-1,0,-1,-1,0,1801*ms,1802*ms,1803*ms,0,0];
row.cold[1].label = 'skipped';
assert(!analyze(row,events,false).issues.includes('skip'));
row.cold[1].trace[4] = 1;
assert(analyze(row,events,false).issues.includes('skip'));
assert.throws(()=>validate(rev,{...row,cold:row.cold.slice(1)}));
assert.throws(()=>validate(rev,{...row,edge:'private.example'}));
assert.throws(()=>audit(2000,[row],{}));
assert.equal(audit(2000,[],{}).verdict,'blocked');
assert.throws(()=>receipts(['private-key']));
const partial = plan.slice(0,8).map(t=>{
  const driver = (index,label)=>({...sample(index,label),trace:t.kind==='probe'?sample(index).trace:null});
  const live = t.kind==='live';
  return {...t,edge:'DEN',cold:live?[driver(0,null)]:Array.from({length:12},(_,i)=>driver(i,i?'hit':'filled')),
    warm:live?[]:Array.from({length:12},(_,i)=>driver(i+13,'hit')),recovery:[]};
});
const comparison = ()=>audit(2000,partial,{}).scenarios['bounded/prompt'].comparable;
assert.equal(comparison(),1);
const moved = partial.at(-1);
moved.edge='SEA';
for (const s of [...moved.cold,...moved.warm]) s.pop='SEA';
assert.equal(comparison(),0);
assert.throws(()=>audit(2000,[...partial,partial[0]],{}));
assert.throws(()=>audit(2000,[{...partial[0],unexpected:'private'}],{}));
const raw = 'r!1001!value!xx!DEN!1800000000000!00000000-0000-4000-a000-000000000001';
assert.throws(()=>receipts([raw,raw]));
const logs = receipts([raw]);
assert(!JSON.stringify(logs).includes(raw));
ledger(logs,false);
assert.throws(()=>ledger({1001:[...logs[1001],...logs[1001]]},false));
const pin = {count:2,sha256:'0'.repeat(64)};
snapshots([pin,pin],logs);
assert.throws(()=>snapshots([pin,{...pin,count:3}],logs));
const cleanup = {deleted:true,services:6,kvDeleted:true,empty:true,storeStatus:404};
teardown(cleanup);
assert.throws(()=>teardown({...cleanup,empty:false}));
const before = {}, identity = {helpers:{},artifacts:{2000:{}}};
for (const [i,role] of ['driver','origin','sync','bounded','probe','live'].entries()) {
  const hash = String(i).repeat(64);
  before[role] = {service:hash,version:1,wasmSha256:hash,filesHash:hash+hash,packageSha512:hash+hash};
  if (i<2) identity.helpers[role] = hash;
  else identity.artifacts[2000][role] = {sha256:hash};
}
packages(before,before,identity,2000);
assert.throws(()=>packages(before,{...before,driver:before.origin},identity,2000));
assert.throws(()=>packages(before,before,identity,1000,before));

async function redaction() {
  const {trial} = await import('./protocol.mjs');
  const payload = 'private-value', token = 'private-token';
  const run = fetch=>trial(plan[0],{put:async()=>{}},fetch,token,'DEN');
  const unexpected = await run(async value=>new Response(payload+value,{
    headers:{'x-served-by':'cache-x-DEN, cache-y-SJC','x-result':token,'x-b05':token}
  }));
  const transport = await run(async()=>{throw new Error(token);});
  for (const r of [unexpected,transport]) {
    const safe = validate(plan[0],r);
    assert.equal(safe.cold[0].pop,null);
    assert.equal(safe.cold[0].trace,null);
    assert.equal(safe.cold[0].label,null);
    for (const canary of [payload,token,'cache-x']) assert(!JSON.stringify(safe).includes(canary));
  }
  assert.equal(unexpected.cold[0].answer,'other');
  assert.equal(transport.cold[0].answer,'transport');
}
redaction().then(()=>console.log('ok - BOUND-05 schedule, disclosure, overlap, clocks, placement, receipts, package identity and retirement'));
