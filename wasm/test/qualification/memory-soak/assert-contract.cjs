'use strict';
const assert=require('node:assert/strict');
const {options,active,assertCapacity,assertComplete}=require('./contract.cjs');
const c=options(['--quick','--rss-mib=512']),budget={rss:100, kernelPeakRss:200};
assert.throws(()=>options([]));assert.throws(()=>options(['--rss-mib=NaN']));assert.throws(()=>options(['--rss-mib=63']));
assert.equal(options(['--rss-mib=512']).rounds*options(['--rss-mib=512']).roundMs,1800000);
assert.deepEqual(Array.from({length:6},(_,i)=>active('alternating',i,c)),[true,false,true,false,true,false]);
assertCapacity(budget,c);assert.throws(()=>assertCapacity({rss:100,kernelPeakRss:c.rssBytes+1},c));
const lane={requests:3*c.requestsPerRound,points:Array.from({length:7},(_,i)=>({atMs:i*c.roundMs,budget})),rounds:Array.from({length:6},(_,i)=>({active:active('alternating',i,c),latency:active('alternating',i,c)?{count:c.requestsPerRound}:undefined})),close:{forced:false},final:{budget,status:{activeRequests:0,observation:{requestsStarted:3*c.requestsPerRound+c.warmup,requestsCompleted:3*c.requestsPerRound+c.warmup,requestsFailed:0,admissionRejected:0,ownedRequests:0,effects:{pending:0},cleanup:{pending:0}}}}};
assertComplete(lane,'alternating',c);
for(const mutate of [v=>v.points.pop(),v=>v.rounds[1].active=true,v=>v.final.status.observation.cleanup.pending=1,v=>v.final.status.observation.requestsCompleted--,v=>v.close.forced=true,v=>v.points[0].budget.kernelPeakRss=c.rssBytes+1]){
  const value=structuredClone(lane);mutate(value);assert.throws(()=>assertComplete(value,'alternating',c));
}
console.log('ok - normal-GC soak: explicit budget, kernel peak rejection, full duration/phase coverage and clean completed ownership');
// Require exact resource recovery; never hide an Immediate or socket by filtering.
(async()=>{
 const {quietPoint}=require('./contract.cjs');const expected=['PipeWrap','TCPServerWrap'];let calls=0,waits=0;
 const p=await quietPoint(async()=>({atMs:calls,resources:calls++===0?['Immediate',...expected]:expected}),async ms=>{assert.equal(ms,50);waits++;},expected);
 assert.equal(p.resourceSettlement.retries,1);assert.equal(waits,1);assert.equal(p.resourceSettlement.unsettled.length,1);
 for(const extra of ['Immediate','TCPSocketWrap']){
  calls=0;await assert.rejects(quietPoint(async()=>{calls++;return {resources:[extra,...expected]};},async()=>{},expected),/persistent quiet resource drift/);assert.equal(calls,11);
 }
 console.log('ok - transient resource callbacks must drain; persistent Immediate/socket drift fails after bounded retries');
})().catch(error=>{console.error(error);process.exitCode=1;});
