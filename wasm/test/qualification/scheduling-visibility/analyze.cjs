'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {correlate}=require('./contract.cjs');
const dir=path.resolve(process.argv[2]),report=JSON.parse(fs.readFileSync(path.join(dir,'report.json')));
assert.equal(report.status,'passed');assert.equal(report.trials.length,2);
const summary={version:'pulse.scheduling-analysis.v1',source:report.sourceRevision,build:report.build,quick:report.config.quick,trials:[]};
const distribution=rows=>{const a=rows.slice().sort((a,b)=>a-b);return {min:a[0],median:a[Math.floor(a.length/2)],max:a.at(-1)};};
for(const t of report.trials){
 assert.equal(t.status,'passed');assert.equal(t.exit.code,0);assert.equal(t.close.forced,false);assert.equal(t.phases.length,5);
 summary.trials.push({concurrency:t.concurrency,peakOwned:t.final.status.observation.peakOwnedRequests,phases:t.phases.map(p=>{
  assert.equal(p.windows.length,3);
  return {name:p.name,windows:p.windows.map(w=>{
   const rows=correlate(w);return {label:w.label,count:rows.length,clientMs:distribution(rows.map(r=>r.clientMs)),dispatchWaitMs:distribution(rows.map(r=>r.clientToDispatchMs)),ownedMs:distribution(rows.map(r=>r.ownedMs)),
    eventLoop:w.after.eventLoop,effects:w.after.effects,...(w.label==='first-wave'?{individual:rows}:{})};
  })};
 })});
}
const out=path.join(dir,'analysis.json');assert.ok(!fs.existsSync(out),'Do not overwrite evidence');fs.writeFileSync(out,JSON.stringify(summary,null,2)+'\n');console.log(out);
