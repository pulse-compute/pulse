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
  const interrupted = mode==='interrupt' || mode==='4029' && budget===1000;
  if (phase==='warm') return [200,'match','hit'];
  if (phase==='recovery') return [200,'match',mode==='cancel'||interrupted?'filled':'hit'];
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
    recovery:['interrupt','4029','cancel'].includes(t.mode)?1:0,warm:burst?12:t.kind==='live'?0:1};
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
      assert(['match','omitted','unavailable','denied','Gateway Timeout','failed','invalid','changed','other','transport'].includes(answer));
      assert([null,'hit','filled','timeout','skipped','bypass'].includes(label));
      assert(site===null || pop(site));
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
  const site = local ? 'LOCAL' : places.every(pop) && new Set(places).size===1 ? places[0] : null;
  if (!site) unknown(places.every(pop)?'mixed':'placement');
  const count = (op,who) => events.filter(e=>e.op===op && (who===undefined || e.client===who)).length;
  const probe = t.kind==='probe';
  const followers = t.cold.slice(1);
  for (const phase of ['cold','recovery','warm']) for (const s of t[phase]) {
    const [status,answer,label] = expected(t,phase,s.index);
    if (s.status===0) unknown('transport');
    else if (status!==s.status || answer!==s.answer || label!==s.label) {
      if (t.mode==='4028' && s.index===1 && s.status===503 && s.answer==='unavailable') unknown('denial');
      else fail('response');
    }
    if (status===403 && (s.answer==='match'||s.answer==='other'||s.status===200)) fail('possible-exposure');
    const who = String(s.index).padStart(2,'0');
    if (count('current',who)!==1) unknown('authorization');
    const recheck = Number(s.answer==='match' || s.answer==='denied');
    if (count('verify',who)!==recheck) unknown('recheck');
    if (!probe) continue;
    if (!s.trace) { unknown('trace'); continue; }
    const [dispatch,observed,ready,enter,ticks,wake,release,transfer,settle,deliver,hand,ack,cleanup] = s.trace;
    const D = t.budget * ms, cutoff = Math.min(D-250*ms,dispatch+150*ms);
    if (cleanup) fail('cleanup');
    if (dispatch<0 || settle<dispatch || deliver<settle || hand<deliver) unknown('continuation');
    if (deliver>=D || settle>=D || (s.status!==504 && hand>=D)) fail('deadline');
    if (s.label==='skipped') {
      if (ticks!==0 || enter>=0 || transfer || observed>=0 || cutoff-dispatch>=ms) fail('skip');
    } else if (ticks>0) {
      if (![0,1].includes(ready) || observed<dispatch || enter<observed || wake<enter || release<wake || settle<release)
        unknown('select');
      if (ticks!==Math.floor((cutoff-enter)/ms)) fail('allowance');
      if (transfer===2 && wake>=cutoff) fail('late-transfer');
      if (transfer!==(s.label==='timeout'?1:2)) fail('ownership');
      lag.push(Math.max(0,wake-cutoff)/ms);
      if (wake-cutoff>25*ms) fail('wake-lag');
    } else unknown('wait');
    if (s.index>0 && phase==='cold') {
      if (t.mode.startsWith('remaining') && Math.abs((D-dispatch)/ms-Number(t.mode.slice(9)))>25) unknown('remaining');
      if (t.mode==='slow' && (ready!==0 || cutoff-dispatch!==150*ms || release<0)) unknown('full-pending');
      if (t.mode==='4028' && s.index===1 && (ready!==0 || ack!==1 || transfer!==2 || hand>=cutoff)) unknown('overlap');
    }
  }
  const reads = events.filter(e=>['value','a','b','c','d'].includes(e.op));
  if (t.kind==='live') {
    if (!['a','b','c','d'].every(op=>count(op)===1) || reads.length!==4) fail('fragments');
  } else {
    const wanted = 1 + Number(t.recovery.length>0 && expected(t,'recovery',12)[2]==='filled');
    if (count('value')!==wanted || reads.length!==wanted) fail('read-count');
  }
  if (count('current')!==all.length) unknown('policy-count');
  if (t.mode==='4028') {
    if (!probe || count('pending','01')!==1 || count('ack','01')!==1 ||
      count('released','xx')!==1 || count('denial','01')!==1 || count('verify','01')!==1) unknown('overlap');
  }
  if (probe && t.mode==='prompt' && !followers.some(s=>s.trace?.[2]===0 && s.trace[7]===2 && s.label==='hit')) unknown('pending-ready');
  if (probe && t.mode==='slow' && count('barrier','00')!==1) unknown('owner-barrier');
  const problems = [...issues];
  return { verdict:problems.some(i=>!i.startsWith('unconfirmed-'))?'fail':problems.length?'inconclusive':'pass',
    issues:problems,site,reads:reads.length,current:count('current'),verify:count('verify'),lag };
}

function metrics(samples,budget) {
  return { n:samples.length, ms:timing(samples.map(s=>s.ms)), overrunMs:timing(samples.map(s=>Math.max(0,s.ms-budget))),
    status:by(samples,s=>s.status), answers:by(samples,s=>s.answer), labels:by(samples,s=>s.label||'none'),
    bytes:samples.reduce((n,s)=>n+s.bytes,0) };
}
function audit(budget,records,events,local=false) {
  const expected = schedule(budget);
  const rows = new Map(records.map(r=>[r.id,r]));
  assert.equal(rows.size,records.length);
  assert(Object.keys(events).every(id=>rows.has(id)));
  const trials = expected.map(t=>{
    const row = rows.get(t.id);
    if (!row) return {...t,verdict:'inconclusive',issues:['missing'],site:null,lag:[]};
    for (const k of Object.keys(t)) assert.equal(row[k],t[k]);
    return {...t,...analyze(row,events[t.id]||[],local)};
  });
  const scenarios = {};
  for (const key of new Set(trials.map(t=>t.kind+'/'+t.mode))) {
    const group = trials.filter(t=>t.kind+'/'+t.mode===key);
    const comparable = group.filter(t=>t.site);
    const sets = comparable.map(t=>rows.get(t.id));
    const verdict = group.some(t=>t.verdict==='fail')?'fail':group.every(t=>t.verdict==='pass')?'pass':'inconclusive';
    scenarios[key] = { verdict, planned:group.length, comparable:sets.length, sites:by(comparable,t=>t.site),
      issues:by(group.flatMap(t=>t.issues),s=>s), reads:comparable.reduce((n,t)=>n+t.reads,0),
      owners:metrics(sets.map(s=>s.cold[0]),budget),followers:metrics(sets.flatMap(s=>s.cold.slice(1)),budget),
      warm:metrics(sets.flatMap(s=>s.warm),budget),recovery:metrics(sets.flatMap(s=>s.recovery),budget),
      wakeLagMs:timing(comparable.flatMap(t=>t.lag)) };
  }
  const all = records.filter(r=>!r.failure).flatMap(r=>[...r.cold,...r.warm,...r.recovery]);
  const blocked = trials.some(t=>t.verdict!=='pass' && !(t.mode==='4028' && t.kind!=='probe' &&
    t.issues.length===1 && t.issues[0]==='unconfirmed-overlap'));
  return {budget,lane:local?'local':'hosted',attempts:records.length,totals:metrics(all,budget),
    verdict:blocked ? 'blocked' : 'observed', scenarios, trials};
}
module.exports = { receipts, validate, analyze, audit };
