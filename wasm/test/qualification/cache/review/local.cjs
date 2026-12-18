'use strict';
const {plan,sites,trial,origin,sleep}=require('./plan.mjs');
const {receipts}=require('../bounded/hosted/audit.cjs');
const run=require('../bounded/hosted/local.cjs');
const {performance}=require('node:perf_hooks');
module.exports=async function rehearse(config,save) {
  const records=new Map(),events={},delay={};
  // Independent Viceroy instances rehearse the same keys. They cannot
  // establish remote placement, cross-site cache independence or KV timing.
  for (const budget of [2000,1000]) for (const site of sites) {
    const tests=plan.filter(t=>t.site===site && t.budget===budget);
    const measured=async(t,...args)=>{
      if (t.mode==='stale-link') {
        const start=performance.now();
        await sleep(2010);
        delay[budget]=Math.min(delay[budget]??Infinity,performance.now()-start);
      }
      if (t.mode==='expired-old') {
        const start=performance.now();
        await sleep(31000);
        const key='expiry'+budget;
        delay[key]=Math.min(delay[key]??Infinity,performance.now()-start);
      }
      return trial(t,...args);
    };
    const keys=await run(config,budget,tests,(t,r)=>records.set(t.id,r),{origin,trial:measured});
    Object.assign(events,receipts(keys));
  }
  save('measurements',{rows:plan.map(t=>records.get(t.id)),events,delay});
};
