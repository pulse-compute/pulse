'use strict';
const assert=require('node:assert/strict');
const {setTimeout:sleep}=require('node:timers/promises');
const {invoke}=require('../../../hosted/hosted.cjs');

// The first real burst must still use a fresh application key. Exercise
// only the denial path, at the scored concurrency, through the same driver.
// Leave the four-fragment first-request control untouched.
const targets=['sync','bounded','probe'];
function accepted(batch) {
  if (batch===null) return false;
  assert(Array.isArray(batch) && batch.length===12);
  for (const r of batch) {
    assert.deepEqual(Object.keys(r).sort(),['denied','ms','status']);
    assert(Number.isFinite(r.ms) && r.ms>=0);
    assert(Number.isInteger(r.status) && r.status>=0 && r.status<=599);
    assert(typeof r.denied==='boolean' && (!r.denied || r.status===403));
    assert(r.status<200 || r.status>=300,'Unexpected unauthenticated success');
  }
  return batch.every(r=>r.denied);
}
function check(rows) {
  assert.deepEqual(Object.keys(rows).sort(),[...targets].sort());
  for (const attempts of Object.values(rows)) {
    assert(attempts.length>=2 && attempts.length<=8);
    let n=0;
    for (const batch of attempts) {
      assert(n<2);
      n=accepted(batch)?n+1:0;
    }
    assert.equal(n,2);
  }
}
async function ready(state,save,config,budget) {
  const rows={};
  for (const kind of targets) {
    const attempts=rows[kind]=[];
    let n=0;
    for (let i=0;i<8 && n<2;i++) {
      let batch=null;
      try {batch=await invoke(config,state,{kind,budget,id:'0000',mode:'readiness'});}
      catch { /* Explicit null means no usable readiness response. */ }
      attempts.push(batch);
      save(rows);
      n=accepted(batch)?n+1:0;
      if (!n) await sleep(3000);
    }
    assert.equal(n,2,'Application readiness incomplete');
  }
  check(rows);
}
module.exports={ready,check};
