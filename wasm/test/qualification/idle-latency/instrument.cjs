'use strict';
// Diagnostic child only: preserve the production constructor-first algorithm.
const assert=require('node:assert/strict'),fs=require('node:fs'),Module=require('node:module');
module.exports=function install(){
 let metrics={};
 globalThis.__pulseIdleMeasure=(name,work)=>{
  const start=performance.now();try{return work();}finally{
   const durationMs=performance.now()-start,row=metrics[name]||={count:0,totalMs:0,maxMs:0};
   row.count++;row.totalMs+=durationMs;row.maxMs=Math.max(row.maxMs,durationMs);
  }
 };
 const providerRequire = Module.createRequire(require.resolve('@pulse-compute/provider-node/server'));
 const target = providerRequire.resolve('@pulse-compute/wasm-host-runtime/runtime/canonical-native-host');
 assert.ok(!require.cache[target]);const original=Module._extensions['.js'];
 Module._extensions['.js']=(module,filename)=>{
  if(filename!==target)return original(module,filename);
  let source=fs.readFileSync(filename,'utf8');
  for(const [before,after] of [
   ['new WebAssembly.Module(wasm)',"globalThis.__pulseIdleMeasure('module',()=>new WebAssembly.Module(wasm))"],
   ['const moduleShape = validateNativeModule(module, plan);',"const moduleShape = globalThis.__pulseIdleMeasure('abi',()=>validateNativeModule(module, plan));"],
   ['wasmSha256: sha256(wasm)',"wasmSha256: globalThis.__pulseIdleMeasure('hash',()=>sha256(wasm))"],
   ['new WebAssembly.Instance(module, { pulse_host: pulseHost, env })',"globalThis.__pulseIdleMeasure('instance',()=>new WebAssembly.Instance(module, { pulse_host: pulseHost, env }))"]
  ]){assert.equal(source.split(before).length,2,'Exact source guard: '+before);source=source.replace(before,after);}
  module._compile(source,filename);
 };
 return {reset(){metrics={};},snapshot:()=>structuredClone(metrics)};
};
