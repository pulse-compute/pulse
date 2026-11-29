'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), http = require('node:http');
const { execFileSync, fork } = require('node:child_process');
const root = path.resolve(__dirname, '../../../..');
const output = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || path.join(require('node:os').tmpdir(), 'pulse-memory-soak-' + Date.now()));
const config = require('./contract.cjs').options(process.argv.slice(2));
const cgroupArgument = process.argv.slice(2).find(arg => arg.startsWith('--cgroup-parent='));
const cgroupParent = cgroupArgument?.slice('--cgroup-parent='.length);
const {prepare: prepareCgroup, verifyMember} = require('./cgroup.cjs');
let enforcement;
assert.ok(!fs.existsSync(output), 'Keep prior attempts; choose a fresh output directory');
fs.mkdirSync(output, { recursive: true });
const project = path.join(output, 'consumer'), hash = value => crypto.createHash('sha256').update(value).digest('hex');
const secrets = { INGRESS_KEY: crypto.randomBytes(32).toString('hex') };
const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const now = Math.floor(Date.now() / 1000);
const token = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture' })).toString('base64url') + '.' + Buffer.from(JSON.stringify({ iss: 'composed-fixture', aud: 'consumer', sub: 'reader', iat: now - 60, exp: now + 7200 })).toString('base64url');
const bearer = 'Bearer ' + token + '.' + crypto.sign('sha256', Buffer.from(token), keys.privateKey).toString('base64url');

const report={version:'pulse.normal-gc-soak.v1',status:'running',config,node:process.version,
 sourceRevision:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),
 workingDiffSha256:hash(execFileSync('git',['diff','HEAD'],{cwd:root})),
 harness:Object.fromEntries(['run.cjs','child.cjs','contract.cjs','cgroup.cjs','cgroup-launch.sh','../memory-attribution/fixture.cjs'].map(p=>[p,hash(fs.readFileSync(path.join(__dirname,p)))])),
 runtimeSha256:hash(fs.readFileSync(path.join(root,'wasm/packages/host-runtime/src/runtime/canonical-native-host.js'))),
 method:'Normal-GC source-workspace Node Native HTTP soak; two separate servers sharing one build; explicit RSS observation budget, not a cgroup/container cap; no heap snapshots, sampling profiler, forced GC, trim or source substitution',lanes:{}};
if(cgroupArgument)report.method='Native HTTP soak with a requested per-server cgroup v2 memory.max and swap disabled; compiler/load generator outside each fresh leaf; enforcement must pass preflight and membership checks';
const {active,assertComplete,quietPoint}=require('./contract.cjs');
const save=()=>{const file=path.join(output,'report.json');fs.writeFileSync(file+'.tmp',JSON.stringify(report,null,2)+'\n');fs.renameSync(file+'.tmp',file);};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),children=new Set();
function child(name){
 const group=enforcement?.create(name);
 const proc=fork(path.join(__dirname,'child.cjs'),[],{cwd:project,execArgv:[],...(group?.forkOptions||{}),env:{...process.env,NODE_OPTIONS:''},stdio:['ignore','ignore','pipe','ipc']});
 children.add(proc);let sequence=0,stderr='',fatal,closed=false;const pending=new Map();
 proc.stderr.on('data',d=>{stderr=(stderr+d).slice(-8192);});
 proc.on('message',m=>{
  if(m.event==='budget-breach'){fatal=Error('RSS budget exceeded: '+name);report.lanes[name].budgetBreach=m.sample;report.status='failed';save();for(const p of pending.values()){clearTimeout(p.timer);p.reject(fatal);}pending.clear();for(const c of children)c.kill('SIGKILL');return;}
  const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error)):p.resolve(m.result);
 });
 proc.on('exit',(code,signal)=>{children.delete(proc);report.lanes[name].exit={code,signal};
  if(group){try{report.lanes[name].cgroupAtExit=group.snapshot();}catch(error){report.lanes[name].cgroupReadError=error.message;}}save();fatal||=Error('Child exited '+code+'/'+signal+': '+stderr);for(const p of pending.values()){clearTimeout(p.timer);p.reject(fatal);}pending.clear();});
 proc.on('close',()=>{closed=true;children.delete(proc);});
 proc.on('error',error=>{fatal=error;for(const p of pending.values()){clearTimeout(p.timer);p.reject(error);}pending.clear();});
 return {rpc(op,data={}){if(fatal)return Promise.reject(fatal);return new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);proc.kill('SIGKILL');reject(Error('RPC timeout: '+op));},30000);pending.set(id,{resolve,reject,timer});proc.send({id,op,...data});}).then(result=>{if(group){const sample=group.snapshot();verifyMember(sample,proc.pid);result.cgroup=sample;}return result;});},
 async end(){if(proc.connected)proc.disconnect();if(!closed)await new Promise(resolve=>proc.once('close',resolve));}};
}
function request(port, lane) {
  const at = String(Date.now()), route = '/api/cycle/' + lane, url = `http://127.0.0.1:${port}${route}`, start = performance.now();
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, agent: false, headers: { authorization: bearer, 'x-proof-issued': at,
      'x-proof': crypto.createHmac('sha256', secrets.INGRESS_KEY).update('ingress\nGET\n' + url + '\n' + at).digest('hex') } }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', d => { body += d; }); res.on('error', reject);
      res.on('end', () => { try { assert.equal(res.statusCode, 200, body); assert.equal(body, 'deleted'); resolve(performance.now() - start); } catch (e) { reject(e); } });
    });
    req.on('error', reject); req.setTimeout(15000, () => req.destroy(Error('HTTP deadline'))); req.end();
  });
}
async function batch(port, concurrency, count) {
  const rows = [];
  await Promise.all(Array.from({ length: concurrency }, async (_, lane) => { for (let i = lane; i < count; i += concurrency) rows.push(await request(port, lane)); }));
  rows.sort((a,b) => a-b); return { count: rows.length, p50: rows[Math.floor(rows.length * .5)], p95: rows[Math.min(rows.length-1,Math.floor(rows.length*.95))], max: rows.at(-1) };
}

async function lane(name){
 const row={status:'running',requests:0,points:[],rounds:[]};report.lanes[name]=row;save();let host;
 try{
  host=child(name);
  const s=await host.rpc('start',{buildDir:path.join(project,'dist'),secrets,config});row.runtime=s.runtime;if(s.cgroup)row.cgroupAtStart=s.cgroup;
  await batch(s.address.port,config.concurrency,config.warmup);
  row.points.push(await host.rpc('point'));save();
  for(let round=0;round<config.rounds;round++){
   const start=performance.now(),work=active(name,round,config);let latency;
   if(work){latency=await batch(s.address.port,config.concurrency,config.requestsPerRound);row.requests+=latency.count;}
   const workMs=performance.now()-start;
   await delay(Math.max(50,config.roundMs-workMs));
   const p=await quietPoint(()=>host.rpc('point'),delay,row.points[0].resources);row.points.push(p);
   row.rounds.push({round:round+1,phase:Math.floor(round/config.phaseRounds),active:work,workMs,overrunMs:Math.max(0,workMs-config.roundMs),latency});
   save();console.log(JSON.stringify({lane:name,round:round+1,active:work,requests:row.requests,rssMiB:p.memory.rss/1048576,peakMiB:p.budget.kernelPeakRss/1048576,heapMiB:p.memory.heapUsed/1048576,gc:p.gc.count}));
  }
  await delay(config.settleMs);row.afterIdle=await host.rpc('point');row.close=await host.rpc('close');row.final=await host.rpc('point');
  assertComplete(row,name,config);row.status='passed';save();
 }catch(error){row.status='failed';row.error=error.stack;for(const child of children)child.kill('SIGKILL');if(error.resourceSettlement)row.resourceSettlementFailure=error.resourceSettlement;save();throw error;}
 finally{if(host)await host.end();}
}
const deadline=setTimeout(()=>{report.status='failed';report.error='Whole soak deadline';save();for(const child of children)child.kill('SIGKILL');process.exitCode=1;},config.quick?180000:2400000);
async function cleanupGroups(){
 if(!enforcement)return;report.enforcement.cleanup=[];
 const results=await Promise.allSettled(enforcement.leases.map(group=>group.cleanup()));
 for(const result of results)report.enforcement.cleanup.push(result.status==='fulfilled'?result.value:{error:String(result.reason)});
 save();const failed=results.find(result=>result.status==='rejected');if(failed)throw failed.reason;
}
(async()=>{
 if(cgroupArgument){
  try{assert.ok(cgroupParent,'Pass a delegated cgroup parent');enforcement=prepareCgroup(cgroupParent,config.rssBytes);
   report.enforcement={kind:'cgroup-v2',parent:enforcement.parent,limitBytes:config.rssBytes,ancestors:enforcement.ancestors};
  }catch(error){report.status='blocked';report.error=error.stack;save();process.exitCode=2;return;}
 }
 save();
 require('../memory-attribution/fixture.cjs')({root,output,project,keys,report,hash,save});
 const results=await Promise.allSettled([lane('sustained'),lane('alternating')]);
 const failed=results.find(result=>result.status==='rejected');if(failed)throw failed.reason;
 await cleanupGroups();
 report.status='passed';save();console.log(JSON.stringify({status:'passed',output}));
})().catch(error=>{report.status='failed';report.error=error.stack;save();console.error(error);process.exitCode=1;})
.finally(async()=>{clearTimeout(deadline);for(const child of children)child.kill('SIGKILL');
 if(enforcement&&!report.enforcement.cleanup?.every(row=>row.removed)){try{await cleanupGroups();}catch(error){report.status='failed';report.cleanupError=error.stack;save();process.exitCode=1;}}
});
