'use strict';
const assert=require('node:assert/strict');
function correlate(window){
 const {before,after,client}=window,o=after.status.observation;
 assert.equal(o.requestsCompleted-before.status.observation.requestsCompleted,client.count);
 for(const k of ['requestsFailed','admissionRejected','observerErrors','observationsDropped','ownedRequests'])assert.equal(o[k],0,k);
 assert.equal(after.status.activeRequests,0);assert.equal(o.effects.pending,0);assert.equal(o.cleanup.pending,0);
 assert.equal(after.rows.length,client.count);assert.equal(client.rows.length,client.count);
 const rows=new Map(after.rows.map(r=>[r.id,r]));assert.equal(rows.size,client.count);
 const seen=new Set();
 const result=client.rows.map(c=>{
  assert.ok(!seen.has(c.id));seen.add(c.id);const s=rows.get(c.id);assert.ok(s,'matching dispatch');
  for(const v of [c.startMs,c.endMs,c.connectMs,c.sentMs,c.headersMs,s.dispatchMs,s.ownedStartMs,s.ownedEndMs,s.durationMs])assert.ok(Number.isFinite(v));
  assert.equal(s.status,200);assert.equal(s.outcome,'completed');
  assert.ok(c.startMs<=c.connectMs&&c.connectMs<=c.headersMs&&c.headersMs<=c.endMs);
  assert.ok(c.startMs<=c.sentMs&&c.sentMs<=c.endMs);
  assert.ok(c.startMs<=s.dispatchMs&&s.dispatchMs<=c.endMs,'same-machine monotonic clocks');
  // Completion callback timestamp approximates scope.finish; allow sub-ms callback overhead.
  assert.ok(s.ownedStartMs>=s.dispatchMs-1&&s.ownedEndMs>=s.ownedStartMs);
  return {id:c.id,clientMs:c.endMs-c.startMs,clientToDispatchMs:s.dispatchMs-c.startMs,
   dispatchToOwnedStartMs:s.ownedStartMs-s.dispatchMs,ownedMs:s.durationMs,
   ownedEndToClientEndMs:c.endMs-s.ownedEndMs,connectMs:c.connectMs-c.startMs,
   sendToDispatchMs:s.dispatchMs-c.sentMs};
 });
 assert.equal(after.effects['crypto.verifyMacText'],client.count);
 assert.equal(after.effects['kv.getVersioned'],client.count);
 assert.equal(after.effects.other,undefined,'all fixture effects must retain canonical identity');
 return result;
}
module.exports={correlate};
