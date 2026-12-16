'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {schedule,plan,audit,validate,phaseIssues,profile,experiment,calibration}=require('./audit.cjs');
const all=new Set();
for (const budget of [2000,1000]) {
  const rows=schedule(budget);
  assert.equal(rows.length,105);
  for (const t of rows) {
    assert(!all.has(t.id)); all.add(t.id);
    assert.equal(t.budget,budget);
  }
  for (const delay of [40,700,1450]) for (const policyKV of [false,true])
    for (const coordination of [false,true])
      assert.equal(rows.filter(t=>t.delay===delay && t.policyKV===policyKV && t.coordination===coordination).length,5);
  for (const mode of ['remaining350','remaining200','4028']) for (const kind of ['probe','sync','bounded'])
    assert.equal(rows.filter(t=>t.mode===mode && t.kind===kind).length,5);
  assert.equal(audit(budget,[],{},true).verdict,'blocked');
}
const t=[...plan(2000,[])][0];
const raw={index:0,status:200,answer:'match',bytes:63,label:'filled',ms:45,offset:0,pop:null,
  trace:[10,11,1,12,149,13,14,2,15,16,100,0,0],phases:[1,8,17,50,54,56,61,65,68]};
const row=validate(t,{id:t.id,edge:'LOCAL',cold:[raw],warm:[],recovery:[]});
assert.deepEqual(phaseIssues(row),[]);
function change(fn) {
  const x=structuredClone(row);
  fn(x.cold[0]);
  return x;
}
assert(phaseIssues(change(s=>s.phases[2]=9)).includes('phase-order'));
assert(phaseIssues(change(s=>s.phases[8]=-1)).includes('unconfirmed-fill'));
assert(phaseIssues(change(s=>s.phases[8]=2e9)).includes('phase-deadline'));
assert(phaseIssues(change(s=>s.phases=null)).includes('unconfirmed-phases'));
assert.throws(()=>validate(t,change(s=>s.phases[4]='private')));
assert.throws(()=>validate(t,change(s=>s.phases.push(1))));
assert.throws(()=>audit(2000,[row,row],{},true));
assert.throws(()=>audit(2000,[{...row,calibration:33}],{},true));
assert.equal(calibration([change(s=>s.trace[0]=9e8)]).adjustMs,100);
const timeout=change(s=>{
  s.status=504;s.label=null;s.answer='Gateway Timeout';
  s.phases=[1,8,17,-1,-1,-1,-1,-1,-1];
});
assert.equal(profile([timeout,row]).headersMs.n,1);
assert.equal(profile([timeout,row]).expired.contentHeaders,1);
assert.equal(profile([timeout]).recheckMs.p50,null);

async function signals() {
  const revoked=schedule(2000).find(s=>s.mode==='4028' && s.kind==='probe');
  const offered=new Set(),events=[];
  const markers={has:k=>offered.has(k),set:k=>offered.add(k)};
  const store={put:k=>events.push(k)};
  const call=(op,who='01',auth='fixture')=>experiment.origin(new Request('https://origin.test/'+op,
    {headers:{'x-access':[auth,revoked.id,who].join('.')}}),store,'LOCAL',v=>v==='fixture',()=>{},markers);
  assert.equal((await call('pending')).status,403);
  assert.equal((await call('verify')).status,503);
  assert(!events.some(e=>/!(ack|denial)!/.test(e)));
  offered.add('s!'+revoked.id+'!held');
  assert.equal((await call('pending','02')).status,403);
  assert.equal((await call('pending','01','bad')).status,403);
  assert.equal((await call('pending')).status,200);
  assert.equal((await call('verify')).status,403);
  assert.equal((await call('verify','02')).status,200);
  assert.equal(events.filter(e=>e.includes('!denial!')).length,1);
  offered.clear();
  assert.equal((await call('verify')).status,503);
  assert.equal(events.filter(e=>e.includes('!denial!')).length,1);
}

// Re-score actual complete local measurements after individually corrupting
// a signal, window, deadline and marker. No fabricated trace can promote QA.
function replay(dir) {
  for (const b of [2000,1000]) {
    const read=(name,suffix='json')=>fs.readFileSync(path.join(dir,name+'-'+b+'.'+suffix),'utf8');
    const rows=read('attempts','jsonl').trim().split('\n').map(JSON.parse);
    const events=JSON.parse(read('receipts'));
    const check=(r=rows,e=events)=>audit(b,r,e,true);
    assert.deepEqual(check(),JSON.parse(read('report')));
    assert.equal(check().cache05B,'blocked');
    const find=(r,k)=>r.find(t=>t.mode===k && t.kind==='probe');
    const id=find(rows,'4028').id;
    const lost=structuredClone(events);
    lost[id]=lost[id].filter(e=>e.op!=='ack');
    const verdict=check(rows,lost);
    assert.equal(verdict.verdict,'blocked');
    assert(verdict.trials.find(t=>t.id===id).issues.includes('unconfirmed-overlap'));
    for (const [mode,edit] of [
      ['remaining200',s=>{s.trace[4]=1;}],
      ['remaining350',s=>{s.trace[0]-=50e6;}],
      ['4028',s=>{s.trace[10]=b*1e6;}],
      ['4028',s=>{s.phases=null;}],
      ['4028',s=>{s.trace[11]=0;}],
      ['4028',s=>{s.status=200;s.answer='match';s.bytes=63;}]
    ]) {
      const copy=structuredClone(rows);
      const t=find(copy,mode);
      edit(t.cold[1]);
      const result=check(copy);
      assert.equal(result.verdict,'blocked');
      assert.notEqual(result.trials.find(r=>r.id===t.id).verdict,'pass');
      assert.notEqual(result.controls['probe/'+mode].verdict,'pass');
    }
  }
}
signals().then(()=>{
  if (process.argv[2]) replay(process.argv[2]);
  console.log('ok - isolation schedule, calibration, censoring, ordering, fail-closed signals and selected replays');
});
