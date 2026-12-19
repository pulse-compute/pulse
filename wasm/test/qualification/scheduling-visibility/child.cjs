'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),http=require('node:http');
const {AsyncLocalStorage}=require('node:async_hooks');
const {performance,monitorEventLoopDelay}=require('node:perf_hooks');
const {createRequire}=require('node:module');
const {createNodeLauncher}=createRequire(path.join(process.cwd(),'package.json'))('@pulse-compute/provider-node/server');
const now=()=>Number(process.hrtime.bigint())/1e6;
const context=new AsyncLocalStorage(),lag=monitorEventLoopDelay({resolution:10});
let launcher,armed=false,rows=[],effects={},baseline,firstDispatchELU;
// Diagnostic process only: preserve the original HTTP dispatch and its return.
// Context stores a bounded synthetic numeric ID, never request or header values.
const emit=http.Server.prototype.emit;
http.Server.prototype.emit=function(type,...args){
 if(type!=='request'||!armed)return Reflect.apply(emit,this,[type,...args]);
 const id=Number(args[0].headers['x-probe-id']);assert.ok(Number.isSafeInteger(id)&&id>=0);
 assert.ok(rows.length<512,'bounded dispatch records');
 const row={id,dispatchMs:now()};rows.push(row);
 if(!firstDispatchELU)firstDispatchELU=performance.eventLoopUtilization();
 return context.run(row,()=>Reflect.apply(emit,this,[type,...args]));
};
function observe(event){
 if(!armed)return;
 if(event.type==='request-completed'){
  const row=context.getStore();assert.ok(row&&!row.ownedEndMs,'one completion per dispatch');
  row.ownedEndMs=now();row.ownedStartMs=row.ownedEndMs-event.durationMs;
  row.durationMs=event.durationMs;row.phases=event.phases;row.status=event.status;row.outcome=event.outcome;
 }else if(event.type==='effect-settled')effects[event.kind]=(effects[event.kind]||0)+1;
}
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function point(){
 await turn();await turn();const status=launcher.status(),o=status.observation;
 for(const n of [status.activeRequests,o.ownedRequests,o.effects.pending,o.cleanup.pending])assert.equal(n,0);
 return {status,rows:structuredClone(rows),effects:{...effects},clockMs:now(),
  eventLoop:{wholeWindow:performance.eventLoopUtilization(baseline),sinceFirstDispatch:firstDispatchELU?performance.eventLoopUtilization(firstDispatchELU):null,
   delay:{samples:lag.count,minMs:lag.count?lag.min/1e6:null,maxMs:lag.count?lag.max/1e6:null,meanMs:lag.count?lag.mean/1e6:null,p99Ms:lag.count?lag.percentile(99)/1e6:null}}};
}
process.on('message',async m=>{try{let result;
 if(m.op==='start'){
  assert.equal(global.gc,undefined);launcher=createNodeLauncher({target:'native',buildDir:m.buildDir,port:0,maxConcurrentRequests:16,maxDurationMs:10000,maxRequestBodyBytes:1024,secrets:m.secrets,onObservation:observe,maxObservationsPerRequest:128});
  result={...await launcher.start(),runtime:{node:process.version,v8:process.versions.v8},clockMs:now()};lag.enable();baseline=performance.eventLoopUtilization();
 }else if(m.op==='arm'){
  armed=false;await turn();await turn();rows=[];effects={};firstDispatchELU=null;lag.reset();baseline=performance.eventLoopUtilization();result=await point();armed=true;
 }else if(m.op==='point')result=await point();
 else if(m.op==='close'){armed=false;result=await launcher.close();lag.disable();}
 else throw Error('Unknown scheduling probe operation');
 process.send({id:m.id,result});
 }catch(e){process.send({id:m.id,error:e.stack});}});
process.on('disconnect',()=>{lag.disable();context.disable();http.Server.prototype.emit=emit;process.exit();});
