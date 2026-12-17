'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {audit}=require('./audit.cjs');
const {plan,sites,winner}=require('./plan.mjs');
const {verify,verifyReadiness,preflight,batchOK}=require('./hosted.cjs');
const denied={status:403,denied:true,ms:1};
const full={edge:'AAA',row:Array(12).fill(denied)};
assert(batchOK(full,'AAA'));
assert.throws(()=>batchOK(full,'BBB'));
assert.throws(()=>batchOK({...full,row:full.row.slice(1)},'AAA'));
assert(!batchOK({...full,row:[{status:504,denied:false,ms:2010},...full.row.slice(1)]},'AAA'));
assert.throws(()=>batchOK({...full,row:[{status:200,denied:false,ms:1},...full.row.slice(1)]},'AAA'));
const originCheck={pop:'AAA',status:403,match:true,ms:1};
const direct={edge:'AAA',row:Array(12).fill(originCheck)};
assert(preflight(direct,'AAA',false));
assert(!preflight(direct,'BBB',false));
assert(!preflight(null,'AAA',true));
assert(!preflight({...direct,row:Array(12).fill({...originCheck,pop:'BBB'})},'AAA',false));
assert.throws(()=>preflight({...direct,row:[originCheck]},'AAA',false));
assert.throws(()=>preflight({...direct,row:Array(12).fill({...originCheck,status:200})},'AAA',false));
const local=process.argv[2];
assert(local,'Supply the completed local rehearsal');
const read=name=>JSON.parse(fs.readFileSync(path.join(local,name+'.json')));
const input=read('measurements');
const check=({rows,events,delay},local=true)=>audit(rows,events,local,delay);
const baseline=check(input);
assert.equal(baseline.status,'passed');
assert.equal(baseline.responses,1028);
assert.deepEqual(baseline,read('report'));
assert.equal(plan.length,180);
assert.equal(plan.length,new Set(plan.map(t=>t.id)).size);
assert.deepEqual(plan.map(t=>t.id),plan.map(t=>t.id).sort());
for (const site of sites) for (const budget of [2000,1000]) {
  const group=baseline.groups[site+'-'+budget];
  assert.deepEqual([group.passed,group.policyCases,group.checks,group.confirmedRevocations,
    group.pendingDropped],[45,25,257,2,22]);
}
const dimension=mode=>winner(plan.find(t=>t.mode===mode)).split(':');
for (const [mode,i] of [['tenant',1],['audience',3],['representation',4],['advance',5]]) {
  const primary=dimension(mode==='advance'?'seed-old':'base');
  assert.deepEqual(dimension(mode).flatMap((x,j)=>x===primary[j]?[]:[j]),[i]);
}
const index=mode=>plan.findIndex(t=>t.mode===mode && t.kind==='bounded');
function reject(mode,change) {
  const data=structuredClone(input),row=data.rows[index(mode)];
  change(row,data.events[row.id]);
  assert.equal(check(data).status,'blocked',mode);
}
for (const mode of ['wrong-tenant','wrong-audience','stale-link','revoked-miss','changed-hit','stale-value'])
  reject(mode,r=>Object.assign(r,{answer:'match',status:200}));
reject('rollback',r=>r.label='filled');
reject('expired-old',r=>r.label='hit');
reject('retry-integrity',r=>r.label='hit');
reject('recheck-new',r=>r.answer='other');
reject('tenant',r=>r.private=false);
reject('representation',(_,events)=>events.splice(events.findIndex(e=>e.op==='verify'),1));
reject('prompt',r=>r.cold[1].label='filled');
reject('slow',r=>r.held=0);
assert.throws(()=>check({...input,rows:input.rows.slice(1)}));
assert.throws(()=>check({...input,delay:{...input.delay,expiry1000:29999}}));
assert.throws(()=>check(input,false));

// Exercise the placement oracle in memory. Synthetic placements are never
// written to measurement files and cannot substitute for signed-off QA.
const placed=structuredClone(input);
for (const [i,r] of placed.rows.entries()) {
  r.edge=plan[i].site==='iad'?'AAA':'BBB';
  for (const e of placed.events[r.id]) e.site=r.edge;
  for (const s of r.cold?[...r.cold,...r.warm,...r.recovery]:[r]) s.pop=r.edge;
}
assert.equal(check(placed,false).status,'passed');
// A warm-up success never counts toward either denial batch. The
// replay must reject a missing wave, extra attempts or an earlier 2xx.
const samples={preflight:{},conditioning:{},readiness:{}};
for (const [site,edge] of [['iad','AAA'],['lhr','BBB']]) {
  const ok={edge,row:[{...originCheck,pop:edge,status:200}]};
  samples.preflight[site]={pings:[null,ok],
    direct:Array(4).fill({edge,row:Array(12).fill({...originCheck,pop:edge})})};
  const batches=n=>Object.fromEntries(['transaction','prepared','simple','live'].map(role=>
    [role,Array(n).fill({...full,edge})]));
  samples.conditioning[site]=batches(6);
  samples.readiness[site]=batches(2);
}
const replay=data=>verifyReadiness(name=>data[name],placed.rows);
replay(samples);
for (const mutate of [
  d=>d.conditioning.iad.simple.pop(),
  d=>d.conditioning.iad.live[0].row[0].status=200,
  d=>d.readiness.lhr.transaction.shift(),
  d=>d.readiness.iad.prepared.push(full),
  d=>d.readiness.iad.live.splice(1,0,null),
  d=>d.preflight.iad.pings.unshift(d.preflight.iad.pings.at(-1)),
  d=>d.preflight.lhr.direct.pop(),
]) {
  const copy=structuredClone(samples);
  mutate(copy);
  assert.throws(()=>replay(copy));
}
placed.rows[0].cold[0].pop='CCC';
assert.equal(check(placed,false).status,'blocked');
const collapsed=JSON.parse(JSON.stringify(placed).replaceAll('"BBB"','"AAA"'));
assert.throws(()=>check(collapsed,false),/Distinct application POPs/);
assert.throws(()=>verify(read));
console.log('ok - placement, schedule, policy, TTL, receipts and rejection controls');
