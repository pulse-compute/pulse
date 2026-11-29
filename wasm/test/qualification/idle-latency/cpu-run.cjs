'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), http = require('node:http');
const { execFileSync, fork } = require('node:child_process');
const root = path.resolve(__dirname, '../../../..');
const output = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || path.join(require('node:os').tmpdir(), 'pulse-idle-cpu-' + Date.now()));
const config = require('./contract.cjs').options(process.argv.slice(2));
assert.ok(!fs.existsSync(output), 'Keep prior attempts; choose a fresh output directory');
fs.mkdirSync(output, { recursive: true });
const project = path.join(output, 'consumer'), hash = value => crypto.createHash('sha256').update(value).digest('hex');
const secrets = { INGRESS_KEY: crypto.randomBytes(32).toString('hex') };
const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const now = Math.floor(Date.now() / 1000);
const token = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture' })).toString('base64url') + '.' + Buffer.from(JSON.stringify({ iss: 'composed-fixture', aud: 'consumer', sub: 'reader', iat: now - 60, exp: now + 7200 })).toString('base64url');
const bearer = 'Bearer ' + token + '.' + crypto.sign('sha256', Buffer.from(token), keys.privateKey).toString('base64url');

const report={version:'pulse.idle-cpu.v1',status:'running',config,node:process.version,
 sourceRevision:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),workingDiffSha256:hash(execFileSync('git',['diff','HEAD'],{cwd:root})),
 harness:Object.fromEntries(['cpu-run.cjs','cpu-child.cjs','contract.cjs','../memory-attribution/fixture.cjs'].map(p=>[p,hash(fs.readFileSync(path.join(__dirname,p)))])),
 runtimeSha256:hash(fs.readFileSync(path.join(root,'wasm/packages/host-runtime/src/runtime/canonical-native-host.js'))),trials:[],
 method:'Diagnostic 100us CPU sampling; Inspector is enabled through a control RPC before measured HTTP; not an uninstrumented latency comparison; raw profiles retained locally only'};
const {validateWindow}=require('./contract.cjs');let sequence=0;
const save=()=>{const p=path.join(output,'report.json');fs.writeFileSync(p+'.tmp',JSON.stringify(report,null,2)+'\n');fs.renameSync(p+'.tmp',p);};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),children=new Set();
function child(mode){
 const proc=fork(path.join(__dirname,'cpu-child.cjs'),[mode],{cwd:project,execArgv:[],env:{...process.env,NODE_OPTIONS:''},stdio:['ignore','ignore','pipe','ipc']});
 children.add(proc);let sequence=0,stderr='',fatal,finish;const exited=new Promise(resolve=>finish=resolve),pending=new Map();
 proc.stderr.on('data',d=>{stderr=(stderr+d).slice(-8192);});
 const fail=error=>{fatal=error;for(const p of pending.values()){clearTimeout(p.timer);p.reject(error);}pending.clear();};
 proc.on('message',m=>{const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error)):p.resolve(m.result);});
 proc.on('exit',(code,signal)=>{children.delete(proc);fail(Error('Child exited '+code+'/'+signal+': '+stderr));finish({code,signal});});
 proc.on('error',error=>{fail(error);if(proc.pid)proc.kill('SIGKILL');else{children.delete(proc);finish({spawnError:error.message});}});
 return {rpc(op,data={}){if(fatal)return Promise.reject(fatal);return new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);proc.kill('SIGKILL');reject(Error('RPC timeout: '+op));},30000);pending.set(id,{resolve,reject,timer});proc.send({id,op,...data});});},async end(){if(proc.connected)proc.disconnect();return exited;}};
}
function request(port, lane) {
  const at = String(Date.now()), route = '/api/cycle/' + lane, url = `http://127.0.0.1:${port}${route}`, start = performance.now();
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, agent: false, headers: { authorization: bearer, 'x-proof-issued': at,
      'x-proof': crypto.createHmac('sha256', secrets.INGRESS_KEY).update('ingress\nGET\n' + url + '\n' + at).digest('hex') } }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', d => { body += d; }); res.on('error', reject);
      res.on('end', () => { try { assert.equal(res.statusCode, 200, body); assert.equal(body, 'deleted'); resolve({latencyMs:performance.now()-start,sequence:sequence++,lane}); } catch (e) { reject(e); } });
    });
    req.on('error', reject); req.setTimeout(15000, () => req.destroy(Error('HTTP deadline'))); req.end();
  });
}
async function batch(port, concurrency, count) {
  const rows = [];
  await Promise.all(Array.from({ length: concurrency }, async (_, lane) => { for (let i = lane; i < count; i += concurrency) rows.push(await request(port, lane)); }));
  const ordered=rows.map(r=>r.latencyMs).sort((a,b)=>a-b);return {count:rows.length,p50:ordered[Math.floor(ordered.length*.5)],p95:ordered[Math.min(ordered.length-1,Math.floor(ordered.length*.95))],max:ordered.at(-1),rows};
}

const deadline=setTimeout(()=>{report.status='failed';report.error='CPU probe deadline';save();for(const p of children)p.kill('SIGKILL');process.exitCode=1;},600000);
(async()=>{
 save();require('../memory-attribution/fixture.cjs')({root,output,project,keys,report,hash,save});
 const host=child('plain');try{
  const started=await host.rpc('start',{buildDir:path.join(project,'dist'),secrets});report.runtime=started.runtime;
  await batch(started.address.port,8,config.warmup);
  for(const [name,idleMs,count] of [['warm',0,64],['post-idle-first',config.longIdleMs,1],['recovery',0,64]]){
   const row={name,idleMs,count,status:'running'};report.trials.push(row);row.before=await host.rpc('arm');save();
   if(idleMs){console.log(JSON.stringify({name,state:'idle',idleMs}));await delay(idleMs);}
   row.profilerStart=await host.rpc('cpu-start');row.client=await batch(started.address.port,1,count);
   const stopped=await host.rpc('cpu-stop');const raw=JSON.stringify(stopped.profile);fs.writeFileSync(path.join(output,name+'.cpuprofile'),raw);row.profileSha256=hash(raw);
   row.after=await host.rpc('point');assert.equal(row.after.status.observation.requestsCompleted-row.before.status.observation.requestsCompleted,count);assert.equal(row.after.status.observation.requestsFailed,0);
   const profile=stopped.profile,clock=row.profilerStart;
   assert.ok(profile.startTime>=clock.before.hrUs-1000&&profile.startTime<=clock.after.hrUs+1000,'Profiler/host clocks must agree');
   const offset=((clock.before.perfMs-clock.before.hrUs/1000)+(clock.after.perfMs-clock.after.hrUs/1000))/2;
   const folded=new Map(),nodes=new Map(profile.nodes.map(n=>[n.id,n]));const durations=profile.timeDeltas||[],samples=profile.samples||[];let timestamp=profile.startTime,requestSamples=0;
   assert.equal(row.after.requests.length,count);
   for(let i=0;i<samples.length;i++){
    timestamp+=durations[i]||0;const atMs=timestamp/1000+offset;
    if(!row.after.requests.some(request=>atMs>=request.startMs&&atMs<=request.endMs))continue;
    const f=nodes.get(samples[i])?.callFrame;if(!f)continue;requestSamples++;
    let url=f.url||'';if(url.startsWith('file://'))url=url.slice(7);url=url.startsWith(root+'/')?url.slice(root.length+1):url.startsWith('node:')?url:url.startsWith('wasm:')?'wasm':url?'external':['(idle)','(program)','(garbage collector)','(root)'].includes(f.functionName)?f.functionName:'engine';
    // User-defined function names and arguments are omitted from exported aggregates.
    const key=url+':'+(f.lineNumber+1),v=folded.get(key)||{source:key,samples:0};v.samples++;folded.set(key,v);
   }
   assert.ok(requestSamples>0,'Profiler must observe request execution');
   row.cpu={requestedIntervalUs:100,samples:samples.length,requestSamples,profileDurationUs:profile.endTime-profile.startTime,clockOffsetMs:offset,leafLocations:[...folded.values()].sort((a,b)=>b.samples-a.samples).slice(0,40)};
   row.status='passed';save();console.log(JSON.stringify({name,status:row.status,client:row.client.p50,cpuSamples:row.cpu.samples,top:row.cpu.leafLocations.slice(0,5)}));
  }
  report.close=await host.rpc('close');assert.equal(report.close.forced,false);
 }finally{report.exit=await host.end();save();}
 assert.equal(report.exit.code,0);assert.equal(report.exit.signal,null);report.status='passed';save();console.log(JSON.stringify({status:report.status,output}));
})().catch(error=>{report.status='failed';report.error=error.stack;save();console.error(error);process.exitCode=1;})
.finally(()=>{clearTimeout(deadline);for(const p of children)p.kill('SIGKILL');});
