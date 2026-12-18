'use strict';
const assert=require('node:assert/strict'),{correlate}=require('./contract.cjs');
const row={client:{count:1,rows:[{id:7,startMs:10,connectMs:11,sentMs:12,headersMs:29,endMs:30}]},before:{status:{observation:{requestsCompleted:0}}},after:{status:{activeRequests:0,observation:{requestsCompleted:1,requestsFailed:0,admissionRejected:0,observerErrors:0,observationsDropped:0,ownedRequests:0,effects:{pending:0},cleanup:{pending:0}}},effects:{'crypto.verifyMacText':1,'kv.getVersioned':1},rows:[{id:7,dispatchMs:20,ownedStartMs:21,ownedEndMs:28,durationMs:7,status:200,outcome:'completed'}]}};
const result=correlate(row)[0];assert.equal(result.clientToDispatchMs,10);assert.equal(result.ownedMs,7);assert.equal(result.ownedEndToClientEndMs,2);
assert.equal(result.clientMs,result.clientToDispatchMs+result.dispatchToOwnedStartMs+result.ownedMs+result.ownedEndToClientEndMs);
for(const change of [r=>r.after.rows[0].id=8,r=>r.after.rows[0].dispatchMs=9,r=>r.after.rows[0].ownedEndMs=undefined,r=>r.after.status.observation.observationsDropped++,r=>r.after.effects.other=1,r=>delete r.after.effects['kv.getVersioned']]){const r=structuredClone(row);change(r);assert.throws(()=>correlate(r));}
console.log('ok - scheduling correlation: exact IDs, complete clocks and canonical effect names, no lost observations');
