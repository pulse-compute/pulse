'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {schedule,audit,experiment,checkSwitch,activations,activationIds}=require('./audit.cjs');
const original=require('../schedule.cjs');
const diagnostic=require('../isolation/audit.cjs');

const {check}=require('./readiness.cjs');
const denied={status:403,ms:10,denied:true};
const batch=Array(12).fill(denied);
const ready={sync:[batch,batch],bounded:[batch,batch],probe:[null,batch,batch]};
check(ready);
assert.throws(()=>check({...ready,sync:[batch]}));
assert.throws(()=>check({...ready,probe:[[{status:200,denied:false,ms:5},...batch.slice(1)],batch,batch]}));
async function signals(budget) {
  const queue=[409,200,200];
  assert.deepEqual(await experiment.admit(async op=>{assert.equal(op,'prime');return queue.shift();}),[409,200]);
  assert.equal(queue.length,1);
  assert.deepEqual(await experiment.admit(async()=>403),[403]);
  assert.deepEqual(await experiment.admit(async()=>409),Array(6).fill(409));
  const rows=schedule(budget);
  const markersForRun=activationIds(budget,rows).map(id=>'s!'+id+'!active');
  activations(budget,rows,markersForRun);
  assert.throws(()=>activations(budget,rows,markersForRun.slice(1)));
  assert.throws(()=>activations(budget,rows,['s!0000!active',...markersForRun]));
  assert.deepEqual(rows,original.schedule(budget).map(t=>({...t,id:String(Number(t.id)+2300)})));
  const prior=new Set(diagnostic.schedule(budget).map(t=>t.id));
  assert(rows.every(t=>!prior.has(t.id)));
  assert.equal(audit(budget,[],{},true).verdict,'blocked');
  const find=mode=>rows.find(t=>t.kind==='probe' && t.mode===mode).id;
  const slow=find('slow'),revoked=find('4028');
  let active;
  const state={list:async o=>{
    assert.deepEqual(o,{prefix:'s',noSync:false,limit:200});
    return {list:active?['s!'+active+'!active','s!'+rows[0].id+'!active']:[]};
  },put:k=>events.push(k)};
  const flags=new Map(),events=[];
  const markers={has:k=>flags.has(k),set:k=>flags.set(k,'1')};
  const call=(op,id,who='00',token='test')=>experiment.origin(new Request('https://origin.test/'+op,
    {headers:{'x-access':[token,id,who].join('.')}}),state,'LOCAL',
    v=>v==='test',()=>{},markers).then(r=>r.status);
  assert.equal(await call('launch',slow),403);
  assert.equal(await call('current',slow,'00','invalid'),403);
  assert.equal(await call('value',slow),409);
  assert.equal(await call('dropped',slow),403);
  assert.equal(await call('prime',slow),409);
  const list=state.list;
  state.list=async()=>({list:['stray']});
  assert.equal(await call('prime',slow),409);
  state.list=async()=>({list:['s!'+slow+'!active'],cursor:'more'});
  assert.equal(await call('prime',slow),409);
  state.list=list;
  active=slow;
  assert.equal(await call('prime',revoked),409);
  assert.equal(await call('prime',slow,'00','invalid'),403);
  assert.equal(await call('prime',slow),200);
  assert.equal(await call('current',slow),200);
  assert.equal(await call('value',slow),503);
  assert(!events.some(k=>k.includes('!barrier!')));
  assert.equal(await call('dropped',slow,'01'),403);
  assert.equal(await call('dropped',slow),200);
  assert.equal(await call('pending',revoked,'01'),403);
  assert.equal(await call('verify',revoked,'01'),503);
  active=revoked;
  assert.equal(await call('current',revoked),200);
  const owner=call('value',revoked);
  await new Promise(r=>setTimeout(r,10));
  assert.equal(await call('pending',revoked,'01'),200);
  assert.equal(await owner,200);
  assert.equal(await call('verify',revoked,'01'),403);
  assert.equal(await call('verify',revoked,'02'),200);
  flags.clear();
  assert.equal(await call('verify',revoked,'01'),503);
}
function replay(budget,dir) {
  const read=(n,ext='json')=>fs.readFileSync(path.join(dir,n+'-'+budget+'.'+ext),'utf8');
  const rows=read('attempts','jsonl').trim().split('\n').map(JSON.parse);
  let events=JSON.parse(read('receipts'));
  const report=JSON.parse(read('report'));
  if (budget===1000) {
    const preflight=report.lane==='hosted'?JSON.parse(read('switch')):
      experiment.preflight.map(t=>({...rows.find(r=>r.mode===t.mode && r.kind===t.kind),id:t.id}));
    checkSwitch(preflight);
    if (report.lane==='hosted') events=checkSwitch(preflight,events);
    const stale=structuredClone(preflight);
    stale[0].cold[0].status=200;
    assert.throws(()=>checkSwitch(stale));
    assert.throws(()=>checkSwitch(preflight.slice(1)));
  }
  const check=(r,e)=>audit(budget,r,e,report.lane==='local');
  assert.deepEqual(check(rows,events),report);
  const rejected=structuredClone(rows);
  rejected[0].admission=[200,200];
  assert.throws(()=>check(rejected,events));
  assert.equal(report.attempts,170);
  assert.equal(report.totals.n,1805);
  for (const [mode,edit,issue] of [
    ['prompt',r=>r.held=503,'unconfirmed-owner-start'],
    ['slow',(r,e)=>e.splice(e.findIndex(x=>x.op==='barrier'),1),'unconfirmed-owner-barrier'],
    ['4028',r=>r.cold[1].trace[11]=0,'unconfirmed-overlap'],
    ['remaining350',r=>r.cold[1].trace[4]=126,'unconfirmed-ticks'],
    ['remaining200',r=>r.cold[1].trace[4]=1,'skip'],
    ['interrupt',r=>r.recovery[0].phases=null,'unconfirmed-phases'],
    ['4031',r=>r.cold[0].offset=r.cold[1].offset,'unconfirmed-skew'],
    ['prompt',r=>r.warm[0].phases[2]=0,'unexpected-fallback']
  ]) {
    const [rs,es]=structuredClone([rows,events]);
    const t=rs.find(t=>t.mode===mode && t.kind==='probe');
    edit(t,es[t.id]);
    const result=check(rs,es);
    assert.equal(result.verdict,'blocked');
    assert(result.trials.find(v=>v.id===t.id).issues.includes(issue),issue);
    assert.notEqual(result.scenarios['probe/'+mode].verdict,'pass');
  }
}
(async()=>{
  for (const budget of [2000,1000]) {
    await signals(budget);
    for (const dir of process.argv.slice(2)) replay(budget,dir);
  }
  console.log('ok - paired schedules, owner routing, authenticated signals, phase and clock evidence');
})().catch(e=>{console.error(e);process.exitCode=1;});
