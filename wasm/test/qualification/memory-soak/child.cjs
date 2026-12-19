'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),v8=require('node:v8');
const {PerformanceObserver}=require('node:perf_hooks');
const {createRequire}=require('node:module');
const {createNodeLauncher}=createRequire(path.join(process.cwd(),'package.json'))('@pulse-compute/provider-node/server');
const {assertCapacity}=require('./contract.cjs');
assert.equal(global.gc,undefined,'No exposed/forced GC in the soak process');
let launcher,config,timer,breached=false;
const gc={count:0,durationMs:0,maxDurationMs:0,byKind:{}};
const observer=new PerformanceObserver(list=>{for(const e of list.getEntries()){
  gc.count++;gc.durationMs+=e.duration;gc.maxDurationMs=Math.max(gc.maxDurationMs,e.duration);
  const kind=String(e.detail?.kind??'unknown');gc.byKind[kind]=(gc.byKind[kind]||0)+1;
}});observer.observe({entryTypes:['gc']});
let sampledPeakRss=0,samples=0,largestSampleGapMs=0,lastSample;
function sampleBudget(){
  const rss=process.memoryUsage.rss(),kernelPeakRss=process.resourceUsage().maxRSS*1024,now=performance.now();
  sampledPeakRss=Math.max(sampledPeakRss,rss);samples++;if(lastSample!==undefined)largestSampleGapMs=Math.max(largestSampleGapMs,now-lastSample);lastSample=now;
  const value={rss,kernelPeakRss,sampledPeakRss,samples,largestSampleGapMs};
  if(config){try{assertCapacity(value,config);}catch(error){
    if(!breached){breached=true;process.send({event:'budget-breach',sample:value});}
    throw error;
  }}return value;
}
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function point(){
  await turn();await turn();const status=launcher.status();
  for(const count of [status.activeRequests,status.observation.ownedRequests,status.observation.effects.pending,status.observation.cleanup.pending])assert.equal(count,0);
  return {atMs:performance.now(),budget:sampleBudget(),memory:process.memoryUsage(),heap:v8.getHeapStatistics(),code:v8.getHeapCodeStatistics(),cpu:process.cpuUsage(),gc:structuredClone(gc),resources:process.getActiveResourcesInfo().sort(),status};
}
process.on('message',async message=>{
  try{
    let result;
    if(message.op==='start'){
      config=message.config;sampleBudget();timer=setInterval(()=>{try{sampleBudget();}catch{}},1000);timer.unref();
      launcher=createNodeLauncher({target:'native',buildDir:message.buildDir,port:0,maxConcurrentRequests:16,maxDurationMs:10000,maxRequestBodyBytes:1024,secrets:message.secrets});
      result={...await launcher.start(),runtime:{node:process.version,v8:process.versions.v8,gcExposed:typeof global.gc!=='undefined'}};
    }else if(message.op==='point')result=await point();
    else if(message.op==='close')result=await launcher.close();
    else throw Error('Unknown soak operation');
    process.send({id:message.id,result});
  }catch(error){process.send({id:message.id,error:error.stack});}
});
process.on('disconnect',()=>{clearInterval(timer);observer.disconnect();process.exit();});
