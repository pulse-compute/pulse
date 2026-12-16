'use strict';
const assert = require('node:assert/strict');
const { hash } = require('../../hosted/build.cjs');
const { schedule } = require('./schedule.cjs');

const ms = 1000000;
const pop = site => typeof site==='string' && /^[A-Z0-9]{3,8}$/.test(site) && !['UNKNOWN','LOCAL'].includes(site);
const by = (rows,key) => Object.fromEntries(Array.from(new Set(rows.map(key)), k=>[k,rows.filter(r=>key(r)===k).length]));
function timing(values) {
  if (!values.length) return null;
  const xs = values.toSorted((a,b)=>a-b);
  const at = q => xs[Math.ceil(q*xs.length)-1];
  return {n:xs.length,p50:at(.5),p95:at(.95),max:at(1)};
}
function receipts(keys) {
  const groups = {};
  assert.equal(keys.length,new Set(keys).size);
  for (const key of keys.toSorted()) {
    if (/^s!\d{4}!(active|held|revoked|dropped)$/.test(key)) continue;
    assert(/^r!\d{4}!(current|verify|pending|ack|denial|released|barrier|value|[abcd])!(xx|\d\d)![A-Z0-9]{3,8}!\d{13}![0-9a-f-]{36}$/.test(key),'Unexpected receipt');
    const [,id,op,client,site,time] = key.split('!');
    (groups[id] ||= []).push({op,client,site,at:Number(time),event:hash(key).slice(0,16)});
  }
  return groups;
}
function expected(t,phase,i) {
  const { mode,kind,budget } = t;
  const interrupted = mode==='owner' && t.delay>=budget || mode==='interrupt' || mode==='4029' && budget===1000;
  if (phase==='warm') return [200,'match','hit'];
  if (phase==='recovery') {
    // A 2 s owner expiring on 4029 is still a failed control. Its independent
    // retry must refill. Do not count that second read as a duplicate fill.
    const expired = mode==='4029' && t.cold[0].status===504;
    return [200,'match',mode==='cancel'||interrupted||expired?'filled':'hit'];
  }
  if (kind==='live') return [200,'match',null];
  if (i===0) return interrupted ? [504,'Gateway Timeout',null] :
    mode==='cancel' ? [403,'denied',null] : [200,'match','filled'];
  if (mode==='4028' && i===1) return [403,'denied',null];
  if (mode==='prompt' || mode==='4028') return [200,'match','hit'];
  if (kind==='sync') return mode.startsWith('remaining') || mode==='4031' && budget===1000
    ? [504,'Gateway Timeout',null] : [200,'match','hit'];
  const tag = mode==='remaining200'?'skipped':'timeout';
  return mode!=='4031' && i<=(mode==='slow'?5:1)?[200,'omitted',tag]:[503,'unavailable',tag];
}
function shape(t) {
  const burst = ['prompt','slow'].includes(t.mode);
  return {cold:burst?12:t.mode.startsWith('remaining')||t.mode==='4028'?3:t.mode==='4031'?2:1,
    recovery:['interrupt','4029','cancel'].includes(t.mode)?1:0,warm:burst?12:t.kind==='live'||t.mode==='owner'?0:1};
}
function validate(t,r) {
  assert.equal(r.id,t.id);
  assert(r.edge===null || r.edge==='LOCAL' || pop(r.edge));
  const safe = { ...t, edge:r.edge };
  for (const [phase,n] of Object.entries(shape(t))) {
    assert(Array.isArray(r[phase]) && r[phase].length===n);
    safe[phase] = r[phase].map((s,i)=>{
      const {index,status,answer,bytes,ms,offset,pop:site,label,trace} = s;
      assert.equal(index,i+({cold:0,recovery:12,warm:13})[phase]);
      assert([status,bytes,ms,offset].every(v=>Number.isSafeInteger(v)&&v>=0));
      assert(status===0 || status>=100 && status<=599);
      assert.equal(status===0,answer==='transport');

      assert(['match','omitted','unavailable','denied','Gateway Timeout','failed','invalid','changed','other','transport'].includes(answer));
      assert([null,'hit','filled','timeout','skipped','bypass'].includes(label));
      assert(site===null || pop(site));
      if (t.kind!=='probe') assert.equal(trace,null);
      assert(trace===null || Array.isArray(trace) && trace.length===13 && trace.every(Number.isSafeInteger));
      return { index,status,answer,bytes,ms,offset,pop:site,label,trace };
    });
  }
  return safe;
}

function analyze(t,events,local) {
  if (t.failure) return {verdict:'inconclusive',site:null,issues:['driver'],lag:[]};
  const issues = new Set(), lag = [];
  const fail = code => issues.add(code);
  const unknown = code => issues.add('unconfirmed-'+code);
  const all = [...t.cold,...t.recovery,...t.warm];
  const places = [t.edge,...all.map(s=>s.pop),...events.map(e=>e.site)];
  const simulated = t.edge==='LOCAL' && all.every(s=>s.pop===null) && events.every(e=>e.site==='LOCAL');
  const site = local ? (simulated?'LOCAL':null) : places.every(pop) && new Set(places).size===1 ? places[0] : null;
  if (!site) unknown(places.every(pop)?'mixed':'placement');
  const count = (op,who) => events.filter(e=>e.op===op && (who===undefined || e.client===who)).length;
  const probe = t.kind==='probe';
  const revocation = t.mode==='4028';
  const followers = t.cold.slice(1);
  for (const phase of ['cold','recovery','warm']) for (const s of t[phase]) {
    const [status,answer,label] = expected(t,phase,s.index);
    // Both schema and revoke use six ASCII characters in the fixed synthetic body.
    if (s.answer==='match' && s.bytes!==63) fail('length');
    if (s.status===0) unknown('transport');
    else if (status!==s.status || answer!==s.answer || label!==s.label) {
      if (revocation && s.index===1 && [503,504].includes(s.status)) unknown('denial');
      else if (revocation && s.index===2 && [503,504].includes(s.status)) unknown('sibling');
      else fail('response');
    }
    if (status===403 && (s.answer==='match'||s.answer==='other'||s.status===200)) fail('possible-exposure');
    const who = String(s.index).padStart(2,'0');
    if (count('current',who)!==1) unknown('authorization');
    const recheck = count('verify',who);
    if (recheck>1 || count('current',who)>1) fail('duplicate-policy');
    if (s.answer==='match' || status===403) {
      if (recheck!==1) unknown('recheck');
    } else if (recheck && s.status!==504) unknown('recheck');
    if (!probe) continue;
    if (!s.trace) { unknown('trace'); continue; }
    const [dispatch,observed,ready,enter,ticks,wake,release,transfer,settle,deliver,hand,ack,cleanup] = s.trace;
    const D = t.budget * ms, cutoff = Math.min(D-250*ms,dispatch+150*ms);
    if (cleanup) fail('cleanup');
    if (dispatch<0) {
      unknown('before-lookup');
      if (t.mode.startsWith('remaining') && phase==='cold' && s.index>0) unknown('remaining');
      continue;
    }
    if (settle<dispatch || deliver<settle || hand<deliver) unknown('continuation');
    if (deliver>=D || settle>=D || (s.status!==504 && hand>=D)) fail('deadline');
    if (s.label==='skipped') {
      if (ticks!==0 || enter!==-1 || transfer || observed!==-1 || wake!==-1 || release!==-1 || cutoff-dispatch>=ms) fail('skip');
    } else if (ticks>0) {
      if (![0,1].includes(ready) || observed<dispatch || enter<observed || wake<enter || release<wake || settle<release)
        unknown('select');
      if (ticks!==Math.floor((cutoff-enter)/ms)) fail('allowance');
      if (transfer===2 && wake>=cutoff) fail('late-transfer');
      if ((s.label==='timeout' && transfer!==1) || (['hit','filled'].includes(s.label) && transfer!==2)) fail('ownership');
      if (![1,2].includes(transfer)) unknown('ownership');
      lag.push(Math.max(0,wake-cutoff)/ms);
      if (wake-cutoff>25*ms) fail('wake-lag');
    } else unknown('wait');
    if (s.index>0 && phase==='cold') {
      if (t.mode.startsWith('remaining') && Math.abs((D-dispatch)/ms-Number(t.mode.slice(9)))>25) unknown('remaining');
      if (t.mode==='slow' && (ready!==0 || cutoff-dispatch!==150*ms || transfer!==1)) unknown('full-pending');
      if (t.mode==='remaining350' && (ready!==0 || ticks<1 || transfer!==1)) unknown('shortened');
      if (revocation && s.index===1 && (ready!==0 || ack!==1 || transfer!==2 || hand>=cutoff)) unknown('overlap');
    }
  }
  const reads = events.filter(e=>['value','a','b','c','d'].includes(e.op));
  if (t.kind==='live') {
    if (!['a','b','c','d'].every(op=>count(op)===1) || reads.length!==4) fail('fragments');
  } else {
    const wanted = 1 + Number(t.recovery.length>0 && expected(t,'recovery',12)[2]==='filled');
    if (count('value')>wanted || reads.some(e=>e.op!=='value')) fail('read-count');
    if (count('value')<wanted) unknown('read-count');
  }
  if (count('current')!==all.length) unknown('policy-count');
  if (events.some(e=>e.op==='verify' && !all.some(s=>String(s.index).padStart(2,'0')===e.client))) unknown('recheck');
  if (revocation) {
    if (!probe || count('pending','01')!==1 || count('ack','01')!==1 ||
      count('released','xx')!==1 || count('denial','01')!==1 || count('verify','01')!==1 ||
      t.cold[0].label!=='filled' || t.cold[1].answer!=='denied' || t.cold[2].label!=='hit') unknown('overlap');
  }
  if (probe && t.mode==='prompt' && !followers.some(s=>s.trace?.[2]===0 && s.trace[7]===2 && s.label==='hit')) unknown('pending-ready');
  if (probe && t.mode==='slow' && count('barrier','00')!==1) unknown('owner-barrier');
  if (events.some(e=>(['ack','pending','released'].includes(e.op) && (!probe || !revocation)) ||
      (e.op==='denial' && !revocation)))
    fail('unexpected-signal');
  const problems = [...issues];
  return { verdict:problems.some(i=>!i.startsWith('unconfirmed-'))?'fail':problems.length?'inconclusive':'pass',
    issues:problems,site,reads:reads.length,current:count('current'),verify:count('verify'),lag };
}

// HTTP timings include chaining and admission. Only the separate probe
// reports guest times. Keep missing dispatches and expiry after transfer
// separate from actual timeouts and never pool the probe with the candidate.
function clocks(samples,budget) {
  const traces = samples.map(s=>s.trace).filter(Boolean);
  if (!traces.length) return null;
  const seen = traces.filter(t=>t[0]>=0);
  const waits = seen.filter(t=>t[4]>0 && t[5]>=t[3]);
  const cutoff = t=>Math.min((budget-250)*ms,t[0]+150*ms);
  return {
    observed:traces.length, beforeLookup:traces.length-seen.length,
    remainingMs:timing(seen.map(t=>budget-t[0]/ms)),
    pending:seen.filter(t=>t[2]===0).length,
    signalFailed:seen.filter(t=>t[11]===-1).length,
    acknowledged:seen.filter(t=>t[11]===1).length,
    pendingReady:waits.filter(t=>t[2]===0 && t[7]===2 && t[5]<cutoff(t)).length,
    dropped:seen.filter(t=>t[7]===1).length,
    expiredAfterTransfer:samples.filter(s=>s.status===504 && s.trace?.[7]===2).length,
    ticks:timing(waits.map(t=>t[4])),
    waitMs:timing(waits.map(t=>(t[5]-t[3])/ms)),
    wakeLagMs:timing(waits.map(t=>Math.max(0,t[5]-cutoff(t))/ms)),
    afterTransferMs:timing(seen.filter(t=>t[7]===2 && t[10]>=t[6]).map(t=>(t[10]-t[6])/ms))
  };
}

function metrics(samples,budget) {
  return { n:samples.length, clocks:clocks(samples,budget), ms:timing(samples.map(s=>s.ms)), overrunMs:timing(samples.map(s=>Math.max(0,s.ms-budget))),
    status:by(samples,s=>s.status), answers:by(samples,s=>s.answer), labels:by(samples,s=>s.label||'none'),
    bytes:samples.reduce((n,s)=>n+s.bytes,0) };
}
function audit(budget,records,events,local=false,expected=schedule(budget)) {
  const rows = new Map(records.map(r=>[r.id,r]));
  assert.equal(rows.size,records.length);
  assert.deepEqual(records.map(t=>t.id),expected.slice(0,records.length).map(t=>t.id));
  assert(Object.keys(events).every(id=>rows.has(id)));
  const trials = expected.map(t=>{
    const row = rows.get(t.id);
    if (!row) return {...t,verdict:'inconclusive',issues:['missing'],site:null,lag:[]};
    for (const k of Object.keys(t)) assert.equal(row[k],t[k]);
    if (row.failure) assert.deepEqual(row,{...t,failure:'driver'});
    else assert.deepEqual(validate(t,row),row);
    return {...t,...analyze(row,events[t.id]||[],local)};
  });
  // Require same-site placement for the full comparison, even if each
  // individual trial would have been internally consistent by itself.
  for (const t of trials) {
    const peers = trials.filter(p=>p.mode===t.mode && p.trial===t.trial);
    t.paired = !!t.site && peers.every(p=>p.site===t.site);
    if (!t.paired) {
      t.issues.push('unconfirmed-pair');
      if (t.verdict==='pass') t.verdict='inconclusive';
    }
  }
  const scenarios = {};
  for (const key of new Set(trials.map(t=>t.kind+'/'+t.mode))) {
    const group = trials.filter(t=>t.kind+'/'+t.mode===key);
    const comparable = group.filter(t=>t.paired);
    const sets = comparable.map(t=>rows.get(t.id));
    const mode = group[0].mode;
    const optional = ['prompt','slow'].includes(mode) ? 5 : mode.startsWith('remaining') ? 1 : 0;
    const verdict = group.some(t=>t.verdict==='fail')?'fail':group.every(t=>t.verdict==='pass')?'pass':'inconclusive';
    scenarios[key] = { verdict, planned:group.length, passed:group.filter(t=>t.verdict==='pass').length,
      comparable:sets.length, sites:by(comparable,t=>t.site),
      issues:by(group.flatMap(t=>t.issues),s=>s), reads:comparable.reduce((n,t)=>n+t.reads,0),
      current:comparable.reduce((n,t)=>n+t.current,0),verify:comparable.reduce((n,t)=>n+t.verify,0),
      owners:metrics(sets.map(s=>s.cold[0]),budget),followers:metrics(sets.flatMap(s=>s.cold.slice(1)),budget),
      optional:metrics(sets.flatMap(s=>s.cold.slice(1,1+optional)),budget),
      required:metrics(sets.flatMap(s=>s.cold.slice(1+optional)),budget),
      warm:metrics(sets.flatMap(s=>s.warm),budget),recovery:metrics(sets.flatMap(s=>s.recovery),budget),
      wakeLagMs:timing(comparable.flatMap(t=>t.lag)) };
  }
  const probeDeltaMs = {};
  for (const mode of new Set(trials.filter(t=>t.kind==='probe').map(t=>t.mode))) {
    const diffs = {};
    for (const role of ['owners','followers','warm','recovery']) {
      const plain = scenarios['bounded/'+mode][role].ms, probe = scenarios['probe/'+mode][role].ms;
      if (plain && probe) diffs[role] = {n:probe.n,p50:probe.p50-plain.p50,p95:probe.p95-plain.p95};
    }
    probeDeltaMs[mode] = diffs;
  }
  const all = records.filter(r=>!r.failure).flatMap(r=>[...r.cold,...r.warm,...r.recovery]);
  const blocked = trials.some(t=>t.verdict!=='pass' && !(t.mode==='4028' && t.kind!=='probe' &&
    t.issues.length===1 && t.issues[0]==='unconfirmed-overlap'));
  return {budget,lane:local?'local':'hosted',attempts:records.length,totals:metrics(all,budget),
    verdict:blocked ? 'blocked' : 'observed', scenarios, probeDeltaMs, trials};
}
module.exports = { receipts, validate, analyze, audit, shape };
