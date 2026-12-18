'use strict';
// Offline diagnostics only. Never substitute this proxy for a scored wait.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {audit}=require('./audit.cjs');
const {plan}=require('./plan.mjs');
const {wait}=require('../bounded/cases.cjs');

const delta=(end,start)=>Number.isFinite(end)&&Number.isFinite(start)?end-start:null;
const span=xs=>xs.length && xs.every(Number.isFinite)?Math.max(...xs)-Math.min(...xs):null;
const ms=n=>n>=0?Number((n/1e6).toFixed(3)):null;
function guest({phases:p,trace:t}) {
  if (!p || !t) return null;
  const duration=(a,b)=>a>=0 && b>=a?ms(b-a):null;
  return {authorization:duration(p[0],p[1]),headers:duration(p[2],p[3]),
    verifyStart:ms(p[5]),verify:duration(p[5],p[6]),insert:duration(p[7],p[8]),
    lookupToDelivery:duration(t[0],t[9]),transfer:t[7],handoff:ms(t[10])};
}

function describe(row,events) {
  const {id,mode,kind,edge,budget,held,cold,warm}=row;
  const [owner,...followers]=cold;
  // Listings sort by key, not time. A failed fill can cause more reads.
  const receipts=(op,client)=>events.filter(e=>e.op===op && e.client===client).map(e=>e.at);
  const first=(op,client)=>Math.min(...receipts(op,client));
  const value=first('value','xx'), verify=first('verify','00'), current=first('current','00');
  const readers=followers.map(s=>{
    const at=first('current',String(s.index).padStart(2,'0'));
    const revoked=mode==='4028' && s.index===1;
    // Compare only a successful single fill and allowed readers. Keep
    // negative gaps (late readers) and all excluded observations visible.
    const gap=owner.label==='filled' && !revoked && receipts('value','xx').length===1
      ?delta(verify,at):null;
    return {index:s.index,label:s.label,status:s.status,currentFromValue:delta(at,value),
      gap,predicted:gap===null?null:gap<wait.capMs?'hit':'timeout',guestMs:guest(s)};
  });
  return {id,mode,kind,edge,budget,held,owner:owner.label,ownerStatus:owner.status,
    dispatchSpreadMs:span(followers.map(s=>s.offset)),ownerGuestMs:guest(owner),
    originMs:{currentToValue:delta(value,current),valueToVerify:delta(verify,value),
      currentToBarrier:delta(first('barrier','00'),current),
      arrivalSpread:span(readers.map(s=>s.currentFromValue)),
      siblingLead:mode==='4028'?delta(first('current','01'),first('current','02')):null},
    reads:receipts('value','xx').length,readers,
    warmFailures:warm.filter(s=>s.status!==200 || s.label!=='hit')
      .map(s=>({index:s.index,status:s.status,guestMs:guest(s)}))};
}

function timing({rows,events,delay},report) {
  assert(['local','hosted'].includes(report.lane));
  const checked=audit(rows,events,report.lane==='local',delay);
  assert.deepEqual(checked,report,'Report disagrees with the original audit');
  const bursts=rows.map((row,i)=>({...row,...plan[i]})).filter(r=>['prompt','slow','4028'].includes(r.mode))
    .map(r=>{
      assert(!r.failure,'Missing driver measurements for '+r.id);
      return describe(r,events[r.id]||[]);
    });
  const summary={};
  for (const kind of ['bounded','probe']) {
    const all=bursts.filter(b=>b.kind===kind).flatMap(b=>b.readers);
    const compared=all.filter(r=>r.gap!==null);
    const gaps=label=>compared.filter(r=>r.label===label).map(r=>r.gap);
    const hits=gaps('hit'),timeouts=gaps('timeout');
    summary[kind]={compared:compared.length,excluded:all.length-compared.length,
      mismatches:compared.filter(r=>r.predicted!==r.label).length,
      hits:hits.length,maxHitGapMs:hits.length?Math.max(...hits):null,
      timeouts:timeouts.length,minTimeoutGapMs:timeouts.length?Math.min(...timeouts):null};
  }
  return {lane:checked.lane,status:checked.status,failures:checked.failures,capMs:wait.capMs,summary,bursts};
}

if (require.main===module) {
  const dir=process.argv[2];
  assert(dir,'Supply a completed CACHE-05B run directory');
  const read=name=>JSON.parse(fs.readFileSync(path.join(dir,name+'.json')));
  const result=timing(read('measurements'),read('report'));
  console.log(JSON.stringify(result,null,2));
  if (result.status!=='passed') process.exitCode=1;
}
module.exports={timing,describe};
