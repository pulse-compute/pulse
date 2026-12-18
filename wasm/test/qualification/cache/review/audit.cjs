'use strict';
const assert=require('node:assert/strict');
const {plan,bytes,sites}=require('./plan.mjs');
const {analyze}=require('../bounded/hosted/audit.cjs');
const {validate}=require('../bounded/hosted/matrix/audit.cjs');
const {phaseIssues}=require('../bounded/hosted/isolation/audit.cjs');
const {ledger}=require('../bounded/hosted/verify.cjs');

// Define the oracle separately from policy and driver. Denied admissions have
// no verification call. Revocation during a hit or miss must reach verification.
const expected={
  'wrong-tenant':[403,'denied'], 'wrong-audience':[403,'denied'], 'stale-link':[403,'denied'],
  'revoked-hit':[403,'denied',0,1], 'changed-hit':[409,'changed',0,1],
  'revoked-miss':[403,'denied',1,1], 'changed-miss':[409,'changed',1,1],
  'stale-value':[502,'invalid',1,1]
};
const hits=['return','still-warm','recheck-new','rollback','restore','rewarmed-old'];
function contract(t) {
  const [status,answer,reads=0,verify=0]=expected[t.mode]||[200,'match',+!hits.includes(t.mode),1];
  const label=status!==200?null:t.mode==='bypass'?'bypass':reads?'filled':'hit';
  return {status,answer,label,reads,verify};
}
function policy(t,row,events,local) {
  const {status,answer,label,reads,verify}=contract(t);
  const issues=[];
  assert.deepEqual(Object.keys(row).sort(),['admission','answer','edge','id','label','ms','pop','private','size','status']);
  assert.equal(row.id,t.id);
  assert(Number.isSafeInteger(row.ms) && row.ms>=0);
  assert(Array.isArray(row.admission) && row.admission.length>=1 && row.admission.length<=6 &&
    row.admission.at(-1)===200 && row.admission.slice(0,-1).every(n=>[0,409,429,503,504].includes(n)));
  if (row.status!==status || row.answer!==answer || row.label!==label ||
      row.size!==Buffer.byteLength(status===200?bytes(t):answer)) issues.push('response');
  if (status===200 && row.private!==true) issues.push('cache-control');
  const want=['current:00',...reads?['value:xx']:[],...verify?['verify:00']:[]].sort();
  if (events.map(e=>e.op+':'+e.client).sort().join()!==want.join()) issues.push('receipts');
  if (local?row.pop!==null || row.edge!=='LOCAL':row.pop!==row.edge || events.some(e=>e.site!==row.edge))
    issues.push('placement');
  return issues;
}
function audit(rows,events,local,delay) {
  ledger(events,local);
  assert.equal(rows.length,plan.length,'Incomplete test schedule');
  assert(Object.keys(events).every(id=>plan.some(t=>id===t.id)));
  const groups={}, failures=[], places=new Map();
  let samples=0;
  for (const [i,t] of plan.entries()) {
    const r=rows[i], group=events[t.id]||[];
    assert.equal(r.id,t.id);
    const g=groups[t.site+'-'+t.budget]??={trials:0,responses:0,reads:0,checks:0,rechecks:0,
      pendingDropped:0,confirmedRevocations:0,peakLagMs:0,policyCases:0,passed:0};
    g.trials++;
    if (r.failure) {failures.push({id:t.id,issues:['driver']});continue;}
    if (!local) {
      assert(/^[A-Z0-9]{3,8}$/.test(r.edge) && !['UNKNOWN','LOCAL'].includes(r.edge));
      if (!places.has(t.site)) places.set(t.site,r.edge);
      assert.equal(r.edge,places.get(t.site),'Route changed POP');
    }
    let issues=[],n=1;
    if (t.variant) {
      issues=policy(t,r,group,local);
      g.policyCases++;
    } else {
      const row=validate(t,r);
      const proof=analyze(row,group,local);
      issues.push(...proof.issues,...phaseIssues(row));
      if (row.held!==null && row.held!==200) issues.push('owner');
      // Only the phase probe has a pending handshake. The uninstrumented
      // control still has to pass every status, ownership and read check.
      if (t.mode==='4028' && t.kind==='bounded' && issues.includes('unconfirmed-overlap'))
        issues.splice(issues.indexOf('unconfirmed-overlap'),1);
      n=row.cold.length+row.recovery.length+row.warm.length;
      if (t.kind==='probe') {
        g.peakLagMs=Math.max(g.peakLagMs,...proof.lag);
        if (t.mode==='slow' && !issues.length) g.pendingDropped+=row.cold.length-1;
        if (t.mode==='4028' && !issues.length) g.confirmedRevocations++;
      }
    }
    g.reads+=group.filter(e=>e.op==='value').length;
    g.checks+=group.filter(e=>e.op==='current').length;
    g.rechecks+=group.filter(e=>e.op==='verify').length;
    g.responses+=n;
    samples+=n;
    if (issues.length) failures.push({id:t.id,issues});
    else g.passed++;
  }
  assert(local || new Set(places.values()).size===sites.length,'Distinct application POPs required');
  for (const b of [2000,1000]) {
    assert(Number.isFinite(delay[b]) && delay[b]>=2000);
    assert(Number.isFinite(delay['expiry'+b]) && delay['expiry'+b]>=30000);
  }
  return {lane:local?'local':'hosted',sites:Object.fromEntries(places),trials:rows.length,
    responses:samples,groups,failures,status:failures.length?'blocked':'passed'};
}
module.exports={audit,contract};
