'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),v8=require('node:v8');
const {PerformanceObserver}=require('node:perf_hooks'),{createRequire}=require('node:module');
const inspector=require('node:inspector');const session=new inspector.Session();session.connect();
const post=(method,params={})=>new Promise((resolve,reject)=>session.post(method,params,(error,result)=>error?reject(error):resolve(result)));
const mode=process.argv[2];assert.ok(['plain','profile'].includes(mode));assert.equal(global.gc,undefined);
const instrument=mode==='profile'?require('./instrument.cjs')():{reset(){},snapshot:()=>({})};
const {createNodeLauncher}=createRequire(path.join(process.cwd(),'package.json'))('@pulse-compute/provider-node/server');
let launcher,timer,armed=false,requests=[],effects={},gcEvents=[],gcDropped=0,idleSamples=[];
const gcTotals={count:0,durationMs:0};
function observeGC(entries){for(const e of entries){gcTotals.count++;gcTotals.durationMs+=e.duration;if(armed){if(gcEvents.length<1024)gcEvents.push({startMs:e.startTime,durationMs:e.duration,kind:e.detail?.kind});else gcDropped++;}}}
const observer=new PerformanceObserver(list=>observeGC(list.getEntries()));observer.observe({entryTypes:['gc']});
function observe(event){
 if(!armed)return;
 if(event.type==='request-completed'){
  assert.ok(requests.length<512,'bounded request observations');const endMs=performance.now();
  requests.push({requestId:event.requestId,startMs:endMs-event.durationMs,endMs,durationMs:event.durationMs,status:event.status,outcome:event.outcome,phases:event.phases,effects:event.effects,cleanup:event.cleanup});
 }else if(event.type==='effect-settled'){
  const row=effects[event.kind]||={count:0,totalMs:0,maxMs:0};row.count++;row.totalMs+=event.durationMs;row.maxMs=Math.max(row.maxMs,event.durationMs);
 }
}
function sample(){return {atMs:performance.now(),memory:process.memoryUsage(),cpu:process.cpuUsage(),code:v8.getHeapCodeStatistics(),gc:structuredClone(gcTotals)};}
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function point(){await turn();await turn();observeGC(observer.takeRecords());const status=launcher.status();const o=status.observation;
 for(const value of [status.activeRequests,o.ownedRequests,o.effects.pending,o.cleanup.pending])assert.equal(value,0);
 return {...sample(),status,setup:instrument.snapshot(),requests:structuredClone(requests),effects:structuredClone(effects),gcEvents:structuredClone(gcEvents),gcDropped,idleSamples:structuredClone(idleSamples)};
}
process.on('message',async message=>{try{let result;
 if(message.op==='start'){
  launcher=createNodeLauncher({target:'native',buildDir:message.buildDir,port:0,maxConcurrentRequests:16,maxDurationMs:10000,maxRequestBodyBytes:1024,secrets:message.secrets,onObservation:observe,maxObservationsPerRequest:128});
  result={...await launcher.start(),runtime:{node:process.version,v8:process.versions.v8,mode,gcExposed:false}};
  timer=setInterval(()=>{if(armed&&idleSamples.length<64)idleSamples.push(sample());},10000);timer.unref();
 }else if(message.op==='arm'){
  await turn();await turn();observeGC(observer.takeRecords());armed=false;requests=[];effects={};gcEvents=[];gcDropped=0;idleSamples=[];instrument.reset();result=await point();armed=true;
 }else if(message.op==='point')result=await point();
 else if(message.op==='cpu-start'){await post('Profiler.enable');await post('Profiler.setSamplingInterval',{interval:100});const before={perfMs:performance.now(),hrUs:Number(process.hrtime.bigint()/1000n)};await post('Profiler.start');const after={perfMs:performance.now(),hrUs:Number(process.hrtime.bigint()/1000n)};result={started:true,before,after};}
 else if(message.op==='cpu-stop'){result=await post('Profiler.stop');await post('Profiler.disable');}
 else if(message.op==='close')result=await launcher.close();
 else throw Error('Unknown idle-latency operation');
 process.send({id:message.id,result});
 }catch(error){process.send({id:message.id,error:error.stack});}});
process.on('disconnect',()=>{clearInterval(timer);observer.disconnect();session.disconnect();process.exit();});
