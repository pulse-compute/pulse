'use strict';
const assert=require('node:assert/strict');
const {options,validateWindow,gcOverlap,stages}=require('./contract.cjs');
assert.equal(options([]).longIdleMs,180000);
assert.equal(gcOverlap(10,20,[{startMs:8,durationMs:5},{startMs:11,durationMs:1},{startMs:19,durationMs:5}]),4);
assert.equal(gcOverlap(10,20,[{startMs:0,durationMs:10},{startMs:20,durationMs:1}]),0);
assert.equal(gcOverlap(10,20,[{startMs:0,durationMs:50},{startMs:12,durationMs:5}]),10);
const o={requestsCompleted:8,requestsFailed:0,admissionRejected:0,observerErrors:0,observationsDropped:0,ownedRequests:0,effects:{pending:0},cleanup:{pending:0}};
const row={client:{count:8},before:{status:{observation:{requestsCompleted:0}}},after:{status:{activeRequests:0,observation:o},gcDropped:0,requests:Array.from({length:8},()=>({status:200,outcome:'completed'})),setup:Object.fromEntries(stages.map(s=>[s,{count:8}]))},idleRequestedMs:180000,idleElapsedMs:180001};
validateWindow(row,'profile',8);
for(const mutate of [r=>r.after.requests.pop(),r=>r.after.setup.module.count--,r=>r.after.status.observation.observerErrors++,r=>r.after.status.observation.cleanup.pending++,r=>r.idleElapsedMs=179999,r=>r.after.gcDropped++]){const r=structuredClone(row);mutate(r);assert.throws(()=>validateWindow(r,'profile',8));}
const plain=structuredClone(row);plain.after.requests=[];plain.after.setup={};validateWindow(plain,'plain',8);plain.after.setup.module={count:8};assert.throws(()=>validateWindow(plain,'plain',8));
console.log('ok - idle attribution: complete counts/ownership, no dropped observations, full quiet interval, plain/profile separation and nonduplicated GC overlap');
