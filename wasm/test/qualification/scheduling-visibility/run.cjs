'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), http = require('node:http');
const { execFileSync, fork } = require('node:child_process');
const root = path.resolve(__dirname, '../../../..');
const output = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || path.join(require('node:os').tmpdir(), 'pulse-scheduling-visibility-' + Date.now()));
const config = require('../idle-latency/contract.cjs').options(process.argv.slice(2));
assert.ok(!fs.existsSync(output), 'Keep prior attempts; choose a fresh output directory');
fs.mkdirSync(output, { recursive: true });
const project = path.join(output, 'consumer'), hash = value => crypto.createHash('sha256').update(value).digest('hex');
const secrets = { INGRESS_KEY: crypto.randomBytes(32).toString('hex') };
const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const now = Math.floor(Date.now() / 1000);
const token = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture' })).toString('base64url') + '.' + Buffer.from(JSON.stringify({ iss: 'composed-fixture', aud: 'consumer', sub: 'reader', iat: now - 60, exp: now + 7200 })).toString('base64url');
const bearer = 'Bearer ' + token + '.' + crypto.sign('sha256', Buffer.from(token), keys.privateKey).toString('base64url');

const report={version:'pulse.scheduling-visibility.v1',status:'running',config,node:process.version,
 sourceRevision:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),workingDiffSha256:hash(execFileSync('git',['diff','HEAD'],{cwd:root})),
 harness:Object.fromEntries(['run.cjs','child.cjs','contract.cjs','../memory-attribution/fixture.cjs'].map(p=>[p,hash(fs.readFileSync(path.join(__dirname,p)))])),
 runtimeSha256:hash(fs.readFileSync(path.join(root,'wasm/packages/host-runtime/src/runtime/canonical-native-host.js'))),trials:[],
 method:'Sequential diagnostic servers; same-machine monotonic client/HTTP dispatch/owned spans; bounded AsyncLocalStorage correlation and 10ms event-loop histogram; no forced GC or concurrent server trials'};
const {correlate}=require('./contract.cjs');let sequence=0;
const nowMs=()=>Number(process.hrtime.bigint())/1e6;
const save=()=>{const p=path.join(output,'report.json');fs.writeFileSync(p+'.tmp',JSON.stringify(report,null,2)+'\n');fs.renameSync(p+'.tmp',p);};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),children=new Set();
function child(mode){
 const proc=fork(path.join(__dirname,'child.cjs'),[mode],{cwd:project,execArgv:[],env:{...process.env,NODE_OPTIONS:''},stdio:['ignore','ignore','pipe','ipc']});
 children.add(proc);let sequence=0,stderr='',fatal,finish;const exited=new Promise(resolve=>finish=resolve),pending=new Map();
 proc.stderr.on('data',d=>{stderr=(stderr+d).slice(-8192);});
 const fail=error=>{fatal=error;for(const p of pending.values()){clearTimeout(p.timer);p.reject(error);}pending.clear();};
 proc.on('message',m=>{const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error)):p.resolve(m.result);});
 proc.on('exit',(code,signal)=>{children.delete(proc);fail(Error('Child exited '+code+'/'+signal+': '+stderr));finish({code,signal});});
 proc.on('error',error=>{fail(error);if(proc.pid)proc.kill('SIGKILL');else{children.delete(proc);finish({spawnError:error.message});}});
 return {rpc(op,data={}){if(fatal)return Promise.reject(fatal);return new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);proc.kill('SIGKILL');reject(Error('RPC timeout: '+op));},30000);pending.set(id,{resolve,reject,timer});proc.send({id,op,...data});});},async end(){if(proc.connected)proc.disconnect();return exited;}};
}
function request(port, lane) {
  const id=sequence++;let connectMs,sentMs,headersMs;
  const at = String(Date.now()), route = '/api/cycle/' + lane, url = `http://127.0.0.1:${port}${route}`, start = nowMs();
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, agent: false, headers: { 'x-probe-id':String(id),authorization: bearer, 'x-proof-issued': at,
      'x-proof': crypto.createHmac('sha256', secrets.INGRESS_KEY).update('ingress\nGET\n' + url + '\n' + at).digest('hex') } }, res => {
      headersMs=nowMs();let body = ''; res.setEncoding('utf8'); res.on('data', d => { body += d; }); res.on('error', reject);
      res.on('end', () => { try { assert.equal(res.statusCode, 200, body); assert.equal(body, 'deleted'); const endMs=nowMs();resolve({id,latencyMs:endMs-start,startMs:start,endMs,connectMs,sentMs,headersMs,lane}); } catch (e) { reject(e); } });
    });
    req.on('socket',socket=>socket.once('connect',()=>{connectMs=nowMs();}));req.once('finish',()=>{sentMs=nowMs();});
    req.on('error', reject); req.setTimeout(15000, () => req.destroy(Error('HTTP deadline'))); req.end();
  });
}
async function batch(port, concurrency, count) {
  const rows = [];
  await Promise.all(Array.from({ length: concurrency }, async (_, lane) => { for (let i = lane; i < count; i += concurrency) rows.push(await request(port, lane)); }));
  const ordered=rows.map(r=>r.latencyMs).sort((a,b)=>a-b);return {count:rows.length,p50:ordered[Math.floor(ordered.length*.5)],p95:ordered[Math.min(ordered.length-1,Math.floor(ordered.length*.95))],max:ordered.at(-1),rows};
}

async function trial(mode,concurrency){
 const row={mode,concurrency,status:'running',requests:0,phases:[]};report.trials.push(row);save();const host=child(mode);
 try{
  const started=await host.rpc('start',{buildDir:path.join(project,'dist'),secrets});row.runtime=started.runtime;
  await batch(started.address.port,8,config.warmup);row.warmed=await host.rpc('point');
  for(const [name,idleMs] of [['baseline-1',0],['baseline-2',0],['baseline-3',0],['short-idle',config.shortIdleMs],['long-idle',config.longIdleMs]]){
   const phase={name,idleMs,windows:[]};row.phases.push(phase);save();
   for(const [label,waves] of [['first-wave',1],['next-seven',7],['tail',config.tailWaves]]){
    const before=await host.rpc('arm'),requested=label==='first-wave'?idleMs:0;
    const idleStart=performance.now();
    // Do not send an RPC at the end of idle before the first HTTP wave.
    if(requested){console.log(JSON.stringify({mode,concurrency,phase:name,state:'idle',idleMs:requested}));await delay(requested);}
    const idleElapsedMs=performance.now()-idleStart;
    const client=await batch(started.address.port,concurrency,waves*concurrency);
    const after=await host.rpc('point');const window={label,idleRequestedMs:requested,idleElapsedMs,before,client,after};
    phase.windows.push(window);row.requests+=client.count;assert.ok(idleElapsedMs>=requested);window.correlated=correlate(window);save();
   }
   console.log(JSON.stringify({mode,concurrency,phase:name,state:'complete',firstWaveMs:phase.windows[0].client.rows.map(r=>r.latencyMs),dispatchWaitMs:phase.windows[0].correlated.map(r=>r.clientToDispatchMs)}));
  }
  row.close=await host.rpc('close');assert.equal(row.close.forced,false);row.final=await host.rpc('point');
  assert.equal(row.final.status.observation.requestsCompleted,row.requests+config.warmup);assert.equal(row.phases.length,5);row.status='passed';save();
 }catch(error){row.status='failed';row.error=error.stack;save();throw error;}
 finally{row.exit=await host.end();if(row.status==='passed'&&(row.exit.code!==0||row.exit.signal!==null)){row.status='failed';save();throw Error('Abnormal child exit');}save();}
}
const deadline=setTimeout(()=>{report.status='failed';report.error='Whole campaign deadline';save();for(const p of children)p.kill('SIGKILL');process.exitCode=1;},config.quick?240000:600000);
(async()=>{
 save();require('../memory-attribution/fixture.cjs')({root,output,project,keys,report,hash,save});
 for(const [mode,c] of [['diagnostic',1],['diagnostic',8]])await trial(mode,c);
 report.status='passed';save();console.log(JSON.stringify({status:report.status,output}));
})().catch(error=>{report.status='failed';report.error=error.stack;save();console.error(error);process.exitCode=1;})
.finally(()=>{clearTimeout(deadline);for(const p of children)p.kill('SIGKILL');});
