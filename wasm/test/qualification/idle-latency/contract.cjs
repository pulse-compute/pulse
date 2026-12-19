'use strict';
const assert=require('node:assert/strict');
const stages=['module','abi','hash','instance'];
function options(args){const quick=args.includes('--quick');return {quick,warmup:quick?16:2048,longIdleMs:quick?1000:180000,shortIdleMs:quick?100:5000,tailWaves:quick?2:56};}
function validateWindow(row,mode,count){
 assert.equal(row.client.count,count);assert.equal(row.after.status.observation.requestsCompleted-row.before.status.observation.requestsCompleted,count);
 for(const key of ['requestsFailed','admissionRejected','observerErrors','observationsDropped'])assert.equal(row.after.status.observation[key],0,key);
 const o=row.after.status.observation;
 for(const value of [row.after.status.activeRequests,o.ownedRequests,o.effects.pending,o.cleanup.pending])assert.equal(value,0);
 assert.equal(row.after.gcDropped,0);
 if(mode==='profile'){
  assert.equal(row.after.requests.length,count);
  for(const key of stages)assert.equal(row.after.setup[key].count,count,key);
  for(const request of row.after.requests){assert.equal(request.status,200);assert.equal(request.outcome,'completed');}
 }else{assert.deepEqual(row.after.setup,{});assert.equal(row.after.requests.length,0);}
 assert.ok(row.idleElapsedMs>=row.idleRequestedMs);
}
function overlapMs(start,end,event){return Math.max(0,Math.min(end,event.startMs+event.durationMs)-Math.max(start,event.startMs));}
module.exports={options,validateWindow,overlapMs,stages};
// Union clipped event intervals: nested GC entries must not double-count time.
function gcOverlap(start,end,events){
 const intervals=events.map(e=>[Math.max(start,e.startMs),Math.min(end,e.startMs+e.durationMs)]).filter(([a,b])=>b>a).sort((a,b)=>a[0]-b[0]);
 let total=0,until=start;for(const [a,b] of intervals){total+=Math.max(0,b-Math.max(a,until));until=Math.max(until,b);}return total;
}
module.exports.gcOverlap=gcOverlap;
