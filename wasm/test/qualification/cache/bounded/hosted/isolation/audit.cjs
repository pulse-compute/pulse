'use strict';
const assert = require('node:assert/strict');
const original = require('../audit.cjs');
const {schedule} = require('./plan.mjs');
const ms = 1_000_000;
const probePins = {
  2000:{sha256:'ad31bde1c9c746027afd8bac9cbbf0301f514425fa209294af6a523a74d1115e',
    sourceSha256:'669ebcc5652d8ca5094fd7827e4550f68c366b199fe046becd0c224215dacfca'},
  1000:{sha256:'08fff5bddff2b5880869f185d77fdfeeaf2453cc3924e23f64a0a9eb058bbd8b',
    sourceSha256:'538b9f23718e16e59fb36b5e3acb335030121340fd02857da74b91cbfff47053'}
};
function stats(xs) {
  const sorted=xs.filter(Number.isFinite).toSorted((a,b)=>a-b);
  const rank=q=>sorted[Math.ceil(q*sorted.length)-1]??null;
  return {n:sorted.length,p50:rank(.5),p95:rank(.95),max:rank(1)};
}
// Freeze one adjustment per budget using preceding, policy-local owner
// dispatches. Never tune against the outcome of a measured follower.
function calibration(rows) {
  const times=rows.filter(t=>t.mode==='owner' && !t.policyKV && !t.failure)
    .map(t=>t.cold[0].trace?.[0]).filter(n=>n>=0).map(n=>n/ms);
  const observed=stats(times);
  return {observed,adjustMs:Math.min(100,Math.round(observed.p50??0))};
}
function *plan(budget,rows) {
  for (const t of schedule(budget)) yield {...t,
    calibration:t.mode.startsWith('remaining')?calibration(rows).adjustMs:0};
}
function validate(t,r) {
  const safe=original.validate(t,r);
  for (const k of ['cold','warm','recovery']) for (const [i,s] of safe[k].entries()) {
    const phases=r[k][i].phases;
    assert(phases===null || (t.kind==='probe' && Array.isArray(phases) && phases.length===9 &&
      phases.every(n=>Number.isSafeInteger(n) && n>=-1 && n<=60_000*ms)));
    s.phases=phases;
  }
  return safe;
}
function withoutPhases(t) {
  if (t.failure) return t;
  const copy={...t};
  for (const k of ['cold','warm','recovery']) copy[k]=t[k].map(({phases,...s})=>s);
  return copy;
}
function phaseIssues(t) {
  if (t.kind!=='probe' || t.failure) return [];
  const problems=new Set();
  for (const s of [...t.cold,...t.recovery,...t.warm]) {
    const p=s.phases,x=s.trace;
    if (!p || !x) { problems.add('unconfirmed-phases'); continue; }
    const seq=[p[0],p[1],x[0],x[9],...p.slice(2),x[10]].filter(n=>n!==-1);
    if (seq.some((n,i)=>n<0 || i && n<seq[i-1])) problems.add('phase-order');
    if (p[0]<0 || (s.status!==504 && p[1]<0) || x[10]<0) problems.add('unconfirmed-phases');
    if (s.label==='filled' && p.some(n=>n<0)) problems.add('unconfirmed-fill');
    if (t.mode==='owner' && p.some((n,i)=>n>=0 && i>0 && p[i-1]<0)) problems.add('phase-gap');
    if (s.label==='hit' && (p[5]<0 || p[6]<0)) problems.add('unconfirmed-recheck');
    if (s.index>0 && s.index!==12 && (p[2]>=0 || p[7]>=0)) problems.add('unexpected-fallback');
    if (p.some(n=>n>=t.budget*ms)) problems.add('phase-deadline');
    if (t.mode==='4028' && s.index===1 && s.answer==='denied' &&
        (p[5]<0 || p[6]<0 || x[7]!==2 || p[5]<x[9])) problems.add('unconfirmed-recheck');
  }
  return [...problems];
}
function profile(rows) {
  const complete=rows.filter(t=>!t.failure && t.cold[0].phases && t.cold[0].trace);
  const phases=complete.map(t=>t.cold[0].phases);
  const duration=(a,b)=>a>=0 && b>=a?(b-a)/ms:null;
  const interval=(a,b)=>stats(phases.map(p=>duration(p[a],p[b])));
  const interrupted={};
  for (const t of complete) {
    const s=t.cold[0],p=s.phases;
    if (s.status!==504) continue;
    const phase=p[1]<0?'authorization':p[2]<0?'lookup':p[3]<0?'contentHeaders':
      p[4]<0?'contentBody':p[5]<0?'beforeRecheck':p[6]<0?'recheck':p[7]<0?'beforeInsert':
      p[8]<0?'insert':'handoff';
    interrupted[phase]=(interrupted[phase]||0)+1;
  }
  return {n:rows.length,withTrace:complete.length,expired:interrupted,
    fills:complete.filter(t=>t.cold[0].label==='filled').length,
    authorizationMs:interval(0,1),headersMs:interval(2,3),bodyMs:interval(3,4),
    recheckMs:interval(5,6),insertMs:interval(7,8),
    contentBeyondDelayMs:stats(complete.map(t=>{
      const p=t.cold[0].phases, value=duration(p[2],p[4]);
      return value===null?null:value-t.delay;
    }))};
}

function audit(budget,rows,events,local) {
  const tests=[...plan(budget,rows)];
  assert(rows.length<=tests.length);
  assert(Object.keys(events).every(id=>rows.some(r=>r.id===id)));
  for (const [i,r] of rows.entries()) {
    const t=tests[i];
    assert.deepEqual(r,r.failure?{...t,failure:'driver'}:validate(t,r));
  }
  const controls=tests.filter(t=>t.mode!=='owner');
  const matched=rows.filter(t=>t.mode!=='owner');
  const receipts=Object.fromEntries(Object.entries(events).filter(([id])=>matched.some(t=>t.id===id)));
  const gates=original.audit(budget,matched.map(withoutPhases),receipts,local,controls);
  const trials=[],cells={};
  for (const [i,t] of tests.entries()) {
    const row=rows[i];
    if (!row) {trials.push({...t,verdict:'inconclusive',issues:['missing']});continue;}
    const owner=t.mode==='owner';
    const result=owner ? original.analyze(row,events[t.id]||[],local) : gates.trials.find(v=>v.id===t.id);
    const issues=[...new Set([...result.issues,...phaseIssues(row)])];
    // Diagnostic cells need matching placement across all four variants.
    const verdict=issues.some(x=>!x.startsWith('unconfirmed-') && x!=='driver')?'fail':
      issues.length?'inconclusive':result.verdict;
    trials.push({...t,...result,issues,verdict});
  }
  for (const t of trials.filter(t=>t.mode==='owner')) {
    const peers=trials.filter(r=>r.mode==='owner' && r.delay===t.delay && r.trial===t.trial);
    t.paired=!!t.site && peers.every(p=>p.site===t.site);
    if (!t.paired) {
      t.issues.push('unconfirmed-pair');
      if (t.verdict==='pass') t.verdict='inconclusive';
    }
    const key=[t.delay,t.policyKV?'kv':'fixture',t.coordination?'marker':'plain'].join('/');
    const cell=cells[key] ||= [];
    if (t.paired) cell.push(rows.find(r=>r.id===t.id));
  }
  // A timing failure must also appear in the per-scenario summary.
  for (const [key,control] of Object.entries(gates.scenarios)) {
    const group=trials.filter(t=>t.kind+'/'+t.mode===key);
    control.passed=group.filter(t=>t.verdict==='pass').length;
    control.verdict=group.some(t=>t.verdict==='fail')?'fail':
      control.passed===control.planned?'pass':'inconclusive';
    control.issues={};
    for (const issue of group.flatMap(t=>t.issues)) control.issues[issue]=(control.issues[issue]||0)+1;
  }
  const profiles=Object.fromEntries(Object.entries(cells).map(([k,group])=>[k,profile(group)]));
  const cal=calibration(rows);
  const blocked=gates.verdict!=='observed' || cal.observed.n!==30 ||
    trials.some(t=>t.verdict!=='pass' && !(t.mode==='4028' && t.kind!=='probe' &&
      t.issues.length===1 && t.issues[0]==='unconfirmed-overlap'));
  return {series:'bound-05-isolation-v1',budget,lane:local?'local':'hosted',cache05B:'blocked',
    verdict:blocked?'blocked':'observed',attempts:rows.length,
    totals:{n:rows.reduce((n,r)=>n+(r.failure?0:r.cold.length+r.warm.length),0)},
    calibration:cal,profiles,controls:gates.scenarios,trials};
}
module.exports={schedule,plan,validate,probePins,audit,calibration,phaseIssues,profile,withoutPhases,stats,experiment:require('./experiment.mjs')};
