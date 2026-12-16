'use strict';
const assert=require('node:assert/strict');
const original=require('../audit.cjs');
const {probePins,validate:sample,phaseIssues,withoutPhases,stats}=require('../isolation/audit.cjs');
const experiment=require('./experiment.mjs');
const {schedule}=experiment;
function validate(t,r) {
  if (r.failure) {
    assert.equal(t.id,r.id);
    assert.equal(r.failure,'driver');
    assert(['setup','active-write','prime','sample','launch','dropped','held'].includes(r.stage));
    return {...t,failure:'driver',stage:r.stage};
  }
  const a=r.admission;
  assert(Array.isArray(a) && a.length>=1 && a.length<=6 && a.at(-1)===200);
  assert(a.slice(0,-1).every(n=>[0,409,429,503,504].includes(n)));
  const needsHold=['prompt','slow','4028'].includes(t.mode);
  assert(needsHold?Number.isInteger(r.held) && r.held>=0 && r.held<=599:r.held===null);
  return {...sample(t,r),admission:a,held:r.held};
}
function application({admission,held,stage,...row}) {return withoutPhases(row);}

// Use only the 20 earlier owner dispatches. No follower timings feed back.
function calibration(rows) {
  const observed=stats(rows.filter(t=>['prompt','slow'].includes(t.mode) && t.kind==='probe' && !t.failure)
    .map(t=>t.cold[0].trace?.[0]).filter(n=>n>=0).map(n=>n/1e6));
  return {observed,adjustMs:Math.min(100,Math.round(observed.p50??0))};
}
function *plan(budget,rows) {
  for (const t of schedule(budget)) yield {...t,
    calibration:t.mode.startsWith('remaining')?calibration(rows).adjustMs:0};
}
function audit(budget,rows,events,local) {
  const tests=[...plan(budget,rows)];
  for (const [i,r] of rows.entries()) {
    const t=tests[i];
    assert.deepEqual(r,r.failure && !r.stage?{...t,failure:'driver'}:validate(t,r));
  }
  const result=original.audit(budget,rows.map(application),events,local,tests);
  const cal=calibration(rows);
  if (cal.observed.n!==20) result.verdict='blocked';
  for (const [i,row] of rows.entries()) {
    const t=result.trials[i], group=result.scenarios[t.kind+'/'+t.mode];
    const extra=phaseIssues(row);
    if (!row.failure && row.held!==null && row.held!==200) extra.push('unconfirmed-owner-start');
    if (!row.failure && row.kind==='probe' && row.mode==='remaining350' &&
        row.cold.slice(1).some(s=>!s.trace || s.trace[4]<75 || s.trace[4]>125))
      extra.push('unconfirmed-ticks');
    if (!row.failure && row.mode==='4031') {
      t.skewMs=row.cold[0].offset-row.cold[1].offset;
      if (t.skewMs<=0 || t.skewMs>=row.cold[1].ms) extra.push('unconfirmed-skew');
    }
    if (!row.failure && row.mode.startsWith('remaining'))
      t.launchMs=row.cold[0].offset;
    if (events[row.id]?.some(e=>e.op==='barrier' &&
        (row.mode!=='slow'||row.kind!=='probe'||e.client!=='00'))) extra.push('unexpected-barrier');
    if (!extra.length) continue;
    result.verdict='blocked';
    if (t.verdict==='pass') group.passed--;
    for (const issue of extra) if (!t.issues.includes(issue)) {
      t.issues.push(issue);
      group.issues[issue]=(group.issues[issue]||0)+1;
    }
    t.verdict=t.issues.some(s=>!s.startsWith('unconfirmed-'))?'fail':'inconclusive';
    if (group.verdict!=='fail') group.verdict=t.verdict;
  }
  return {series:'bound-05-matrix-v4',calibration:cal,...result};
}
// Distinguish a confirmed one-second expiry from a generic failure or
// the previous two-second version still filling a 1,450 ms request.
function checkSwitch(rows,events) {
  const tests=experiment.preflight;
  assert.equal(rows.length,tests.length);
  for (const [i,r] of rows.entries()) {
    const t=tests[i];
    assert.deepEqual(r,validate(t,r));
    assert.equal(r.cold[0].status,504);
    assert.equal(r.cold[0].answer,'Gateway Timeout');
    assert.equal(r.recovery[0].label,'filled');
    assert.equal(r.warm[0].label,'hit');
    if (r.kind==='probe') {
      const s=r.cold[0];
      assert(s.trace[10]>=1e9 && s.trace[10]<1450e6);
      assert(s.phases[2]>=0 && s.phases[3]===-1 && s.phases[7]===-1);
      assert.deepEqual(phaseIssues(r),[]);
    }
  }
  if (!events) return;
  const checks={},measured={};
  for (const [id,group] of Object.entries(events))
    (tests.some(t=>t.id===id)?checks:measured)[id]=group;
  const result=original.audit(1000,rows.map(application),checks,false,tests);
  assert.equal(result.verdict,'observed');
  return measured;
}
function activationIds(budget,rows) {
  const extra=budget===1000?experiment.preflight:[];
  return [...extra,...rows].map(t=>t.id);
}
function activations(budget,rows,keys) {
  const observed=keys.filter(k=>k.startsWith('s!'));
  const ids=activationIds(budget,rows);
  assert.deepEqual(ids,ids.toSorted());
  assert.deepEqual(observed,ids.map(id=>'s!'+id+'!active'));
}
module.exports={audit,schedule,plan,experiment,probePins,validate,checkSwitch,activationIds,activations,readiness:require('./readiness.cjs')};
