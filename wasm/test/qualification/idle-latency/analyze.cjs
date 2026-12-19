'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {validateWindow,gcOverlap}=require('./contract.cjs');
const input=path.resolve(process.argv[2]),r=JSON.parse(fs.readFileSync(path.join(input,'report.json')));
assert.equal(r.status,'passed','Only complete campaigns can produce accepted attribution');
assert.equal(r.trials.length,4);
const mean=values=>values.reduce((a,b)=>a+b,0)/values.length;
const result={version:'pulse.idle-latency-analysis.v1',sourceRevision:r.sourceRevision,build:r.build,quick:r.config.quick,trials:[]};
for(const trial of r.trials){
 assert.equal(trial.status,'passed');assert.equal(trial.phases.length,5);
 const row={mode:trial.mode,concurrency:trial.concurrency,requests:trial.requests,phases:[]};
 for(const phase of trial.phases){
  assert.equal(phase.windows.length,3);const p={name:phase.name,windows:[]};
  for(const w of phase.windows){
   validateWindow(w,trial.mode,w.client.count);
   const a=w.after,count=w.client.count,requests=a.requests;
   const item={label:w.label,count,idleMs:w.idleElapsedMs,client:{p50:w.client.p50,p95:w.client.p95,max:w.client.max,meanMs:mean(w.client.rows.map(x=>x.latencyMs)),...(w.label==='first-wave'?{individualMs:w.client.rows.map(x=>x.latencyMs)}:{})},
    rssBeforeMiB:w.before.memory.rss/1048576,rssAfterMiB:a.memory.rss/1048576,
    idleSamples:a.idleSamples.map(x=>({atMs:x.atMs,rssMiB:x.memory.rss/1048576,gcCount:x.gc.count,codeBytes:x.code.code_and_metadata_size})),
    gcEvents:a.gcEvents.length,windowCpuMs:(a.cpu.user+a.cpu.system-w.before.cpu.user-w.before.cpu.system)/1000,
    setupPerRequestMs:Object.fromEntries(Object.entries(a.setup).map(([k,v])=>[k,v.totalMs/count])),
    effectsPerRequest:Object.fromEntries(Object.entries(a.effects).map(([k,v])=>[k,{count:v.count/count,elapsedMs:v.totalMs/count,maxEffectMs:v.maxMs}]))};
   if(requests.length){
    item.serverMeanMs=mean(requests.map(x=>x.durationMs));
    item.phasesMeanMs=Object.fromEntries(['admissionMs','executionMs','responseMs'].map(k=>[k,mean(requests.map(x=>x.phases[k]))]));
    item.gcOverlapMeanMs=mean(requests.map(x=>gcOverlap(x.startMs,x.endMs,a.gcEvents)));
    item.requestsOverlappingGC=requests.filter(x=>gcOverlap(x.startMs,x.endMs,a.gcEvents)>0).length;
    item.firstServerStartMs=Math.min(...requests.map(x=>x.startMs));
    item.gcEventsBeforeFirstRequest=a.gcEvents.filter(x=>x.startMs+x.durationMs<=item.firstServerStartMs).length;
   }
   p.windows.push(item);
  }
  row.phases.push(p);
 }
 result.trials.push(row);
}
const target=path.join(input,'analysis.json');assert.ok(!fs.existsSync(target),'Preserve prior analysis attempts');fs.writeFileSync(target,JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({status:'passed',analysis:target,measuredRequests:result.trials.reduce((n,t)=>n+t.requests,0)}));
