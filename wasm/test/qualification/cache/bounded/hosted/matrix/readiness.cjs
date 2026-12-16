'use strict';
const assert=require('node:assert/strict');
const {setTimeout:sleep}=require('node:timers/promises');
const {call}=require('../../../hosted/matrix.cjs');

// No trial or claim. Before scoring, require the actual cache applications
// to reject two consecutive unauthenticated requests on the new services.
// The four-fragment first-request control is intentionally never primed.
const targets=['simple','transaction','prepared'];
function check(rows) {
  assert.deepEqual(Object.keys(rows).sort(),[...targets].sort());
  for (const attempts of Object.values(rows)) {
    assert(attempts.length>=2 && attempts.length<=12);
    let ready=0;
    for (const r of attempts) {
      assert.deepEqual(Object.keys(r).sort(),['denied','ms','status']);
      assert(Number.isFinite(r.ms) && r.ms>=0);
      assert(Number.isInteger(r.status) && r.status>=0 && r.status<=599);
      assert(typeof r.denied==='boolean' && (!r.denied || r.status===403));
      assert(r.status<200 || r.status>=300);
      assert(ready<2);
      ready=r.denied?ready+1:0;
    }
    assert.equal(ready,2);
  }
}
async function ready(state,save) {
  const rows={};
  for (const role of targets) {
    const attempts=rows[role]=[];
    let n=0;
    for (let i=0;i<12 && n<2;i++) {
      const start=Date.now();
      let status=0,denied=false;
      try {
        const r=await call('https://'+state.services[role].domain,'page',
          {headers:{'cache-control':'no-store'}});
        status=r.status;
        denied=status===403 && r.bytes.toString()==='denied';
      } catch { /* Retain every failed readiness request. */ }
      attempts.push({status,denied,ms:Date.now()-start});
      save(rows);
      assert(status<200 || status>=300,'Unexpected unauthenticated success');
      n=denied?n+1:0;
      if (!n) await sleep(3000);
    }
  }
  check(rows);
}
module.exports={ready,check};
