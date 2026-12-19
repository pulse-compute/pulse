'use strict';
// Local Compute stack check. Viceroy has a different KV store per service,
// so seed exactly one trial per fresh origin. No control plane involved.
const fs=require('node:fs'), path=require('node:path'),assert=require('node:assert/strict');
const {root}=require('../../../hosted/build.cjs');
const cli=require(path.join(root,'packages/provider-fastly/src/testing/fastly-cli.js'));
const base=path.resolve(__dirname,'..');
const {build}=require(base+'/build.cjs');
const {phaseIssues,schedule,validate}=require(base+'/isolation/audit.cjs');
process.umask(0o077);
const [candidate,dir]=process.argv.slice(2);
fs.mkdirSync(dir,{mode:0o700});
const config=build(candidate,dir,true);
const launcher=cli.inspectFastlyComputeLauncher({viceroyBinary:process.env.PULSE_VICEROY_BIN,required:true});
async function run(t) {
 const active=[];
 async function server(file,options) {
   const packageRoot=fs.mkdtempSync(path.join(dir,'service-'));
   const manifestFile=path.join(packageRoot,'fastly.toml');
   fs.writeFileSync(manifestFile,cli.renderFastlyLocalConfig({name:'check',...options}));
   const service=await cli.startFastlyComputeServe({launcher,packageRoot,manifestFile,wasmFile:file});
   active.push(service);
   return {url:service.baseUrl,useSni:false};
 }
 try {
   const origin=await server(config.files.origin.file,{kvStores:{receipts:{'s!0000!active':JSON.stringify(t)}}});
   const prepared=await server(config.versions[t.budget].prepared.file,{backends:{origin}});
   const driver=await server(config.files.driver.file,{backends:{prepared},kvStores:{receipts:{}}});
   const response=await fetch(driver.url+'/trial',{method:'POST',headers:{'x-control':config.control,'x-access':config.access,'content-type':'application/json'},body:JSON.stringify(t),signal:AbortSignal.timeout(12000)});
   assert.equal(response.status,200);
   const result=await response.json();
   const safe=validate(t,{...result,edge:'LOCAL'});
   if (t.mode!=='owner') assert.equal(safe.warm[0].label,'hit');
   console.log(t.budget,t.mode,safe.cold.map(s=>[s.status,s.label,s.trace?.[11]]),safe.warm.map(s=>s.label),phaseIssues(safe));
   fs.appendFileSync(path.join(dir,'checks.jsonl'),JSON.stringify(safe)+'\n');
   assert(!phaseIssues(safe).length);
   assert.equal(safe.cold[0].label,'filled');
   if (t.mode==='4028') {
     assert.equal(safe.cold[1].status,403);
     assert.equal(safe.cold[1].answer,'denied');
     assert.equal(safe.cold[1].trace[11],1);
     assert.equal(safe.cold[2].label,'hit');
   } else if(t.mode==='remaining350'||t.mode==='remaining200') {
     assert.equal(safe.cold[1].answer,'omitted');
     assert.equal(safe.cold[2].answer,'unavailable');
     assert(safe.cold.slice(1).every(s=>s.label===(t.mode==='remaining350'?'timeout':'skipped')));
   }
 } finally {for(const s of active.reverse()) await s.stop();}
}
(async()=>{
 let failures=0;
 for(const budget of [2000,1000]) for(const mode of ['owner','4028','remaining350','remaining200']) {
   const t=schedule(budget).find(t=>t.kind==='probe'&&t.mode===mode);
   try {await run({...t,calibration:1});}catch(e){failures++;console.log('failure',budget,mode,e.name,e.code);}
 }
 assert.equal(failures,0);
})().catch(e=>{console.error(e.name,e.code);process.exitCode=1});
