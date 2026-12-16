'use strict';
const assert=require('node:assert/strict');
const original=require('../audit.cjs');
const {probePins,validate,phaseIssues,withoutPhases,stats}=require('../isolation/audit.cjs');
const experiment=require('./experiment.mjs');
const {schedule}=experiment;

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
    assert.deepEqual(r,r.failure?{...t,failure:'driver'}:validate(t,r));
  }
  const result=original.audit(budget,rows.map(withoutPhases),events,local,tests);
  const cal=calibration(rows);
  if (cal.observed.n!==20) result.verdict='blocked';
  for (const [i,row] of rows.entries()) {
    const t=result.trials[i], group=result.scenarios[t.kind+'/'+t.mode];
    const extra=phaseIssues(row);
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
  return {series:'bound-05-matrix-v1',calibration:cal,...result};
}
module.exports={audit,schedule,plan,experiment,probePins,validate};
