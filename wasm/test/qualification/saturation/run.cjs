'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync, fork } = require('node:child_process');
const root = path.resolve(__dirname, '../../../..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const output = path.resolve(process.argv.slice(2).find(arg=>!arg.startsWith('--')) || path.join(os.tmpdir(), 'pulse-saturation-' + Date.now()));
const quick = process.argv.includes('--quick');
const composed = process.argv.includes('--composed');
const reuseCodecs = process.argv.includes('--reuse-codecs');
const engineFlags = process.argv.includes('--baseline-engine') ? ['--no-opt','--liftoff-only'] : [];
const secrets = composed ? {INGRESS_KEY:crypto.randomBytes(32).toString('hex')} : {};
const keys = composed ? crypto.generateKeyPairSync('rsa',{modulusLength:2048}) : null;
const issued = Math.floor(Date.now()/1000);
const signed = composed ? Buffer.from(JSON.stringify({alg:'RS256',kid:'fixture'})).toString('base64url')+'.'+Buffer.from(JSON.stringify({iss:'composed-fixture',aud:'consumer',sub:'reader',iat:issued-60,exp:issued+3600})).toString('base64url') : '';
const bearer = composed ? 'Bearer '+signed+'.'+crypto.sign('sha256',Buffer.from(signed),keys.privateKey).toString('base64url') : '';
const rounds = quick ? 3 : 18, perRound = quick ? 48 : 512, roundMs = quick ? 0 : 10000;
assert(!fs.existsSync(output), 'Use a fresh output directory; retain failed attempts');
fs.mkdirSync(output, {recursive: true});
const project = path.join(output, 'consumer');
const report = {version:'pulse.saturation-retention.v1',status:'running',node:process.version,
  platform:process.platform,arch:process.arch,quick,composed,reuseCodecs,engineFlags,rounds,perRound,roundMs,
  sourceRevision:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),
  sourceTree:execFileSync('git',['rev-parse','HEAD^{tree}'],{cwd:root,encoding:'utf8'}).trim(),
  workingDiffSha256:hash(execFileSync('git',['diff','HEAD'],{cwd:root})),
  harness:Object.fromEntries(['run.cjs','server.cjs',...(composed?['../stab03/fixture.cjs']:[])].map(f=>[f,hash(fs.readFileSync(path.join(__dirname,f)))])),
  method:'source-workspace public production launcher; separate server/client processes; fixed keys and payloads; no installed or hosted claim',
  saturation:{}, retention:{}};
const save = () => fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report,null,2)+'\n');
const children = new Set();
function child() {
  const proc = fork(path.join(__dirname,'server.cjs'),reuseCodecs?['--reuse-codecs']:[],{cwd:project,execArgv:['--expose-gc',...engineFlags],stdio:['ignore','ignore','pipe','ipc']});
  children.add(proc);
  let sequence=0, stderr=''; const pending=new Map();
  proc.stderr.on('data',d=>{stderr=(stderr+d).slice(-8192);});
  proc.on('message',m=>{const item=pending.get(m.id);if(!item)return;pending.delete(m.id);clearTimeout(item.timer);m.error?item.reject(Error(m.error)):item.resolve(m.result);});
  proc.on('exit',(code,signal)=>{children.delete(proc);for(const item of pending.values()){clearTimeout(item.timer);item.reject(Error(`server exit ${code}/${signal}: ${stderr}`));}pending.clear();});
  return {proc,rpc(op,data={}){return new Promise((resolve,reject)=>{const id=++sequence;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('RPC timeout: '+op));proc.kill();},30000);
    pending.set(id,{resolve,reject,timer});proc.send({id,op,...data});});},
    async end(){if(proc.connected)proc.disconnect();await new Promise(resolve=>proc.exitCode!==null?resolve():proc.once('exit',resolve));}};
}
function request(port, route='/hello', {held=false,body,method='GET',agent=false}={}) {
  const start=performance.now(); let req;
  const at=String(Date.now()),url=`http://127.0.0.1:${port}${route}`;
  const headers=composed&&route.startsWith('/api/')?{authorization:bearer,'x-proof-issued':at,
    'x-proof':crypto.createHmac('sha256',secrets.INGRESS_KEY).update('ingress\n'+method+'\n'+url+'\n'+at).digest('hex')}:{};
  const result=new Promise((resolve,reject)=>{
    req=http.request({host:'127.0.0.1',port,path:route,method,agent,headers},res=>{
      const chunks=[];res.on('data',b=>chunks.push(b));res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString(),bytes:Buffer.concat(chunks).length,ms:performance.now()-start}));
    });
    req.on('error',reject);req.setTimeout(5000,()=>req.destroy(Error('HTTP probe deadline')));
    if(held){req.setHeader('content-length','5');req.flushHeaders();req.write('x');}else req.end(body);
  });
  // Cancellation is an expected test outcome, never an unhandled rejection.
  result.catch(()=>{});
  return {result,cancel(){req.destroy();},finish(){req.end('done');}};
}
async function waitFor(host,predicate,label) {
  for(let i=0;i<400;i++){const s=await host.rpc('status');if(predicate(s))return s;await delay(5);}
  throw Error('State deadline: '+label);
}
const idle = host => waitFor(host,s=>!s.activeRequests&&!s.observation.ownedRequests&&!s.observation.effects.pending&&!s.observation.cleanup.pending,'idle');
function stats(rows){const a=rows.map(r=>r.ms).sort((a,b)=>a-b);return {count:a.length,min:a[0]??0,p50:a[Math.floor(a.length*.5)]??0,p95:a[Math.min(a.length-1,Math.floor(a.length*.95))]??0,max:a.at(-1)??0};}
async function saturate(target) {
  const host=child(), evidence={status:'running',phases:[]};report.saturation[target]=evidence;save();
  try{
    let s=await host.rpc('start',{target,buildDir:path.join(project,'dist-'+target),observe:true,maxDurationMs:10000}),port=s.address.port;
    const held=Array.from({length:8},()=>request(port,'/echo',{method:'POST',held:true}));
    await waitFor(host,s=>s.activeRequests===8,'eight owners');
    const before=(await host.rpc('status')).observation, rejected=[];
    // Four immediate retry waves deliberately exceed product admission, not a client limiter.
    for(let wave=0;wave<4;wave++)rejected.push(...await Promise.all(Array.from({length:32},(_,i)=>i%2
      ?request(port,'/echo',{method:'POST',body:'x'.repeat(2048)}).result:request(port).result)));
    assert(rejected.every(r=>r.status===503&&r.body==='Service Unavailable'));
    const after=(await host.rpc('status')).observation;
    assert.equal(after.requestsStarted,before.requestsStarted);assert.equal(after.effects.started,before.effects.started);
    assert.equal(after.admissionRejected-before.admissionRejected,128);assert.equal(after.peakOwnedRequests,8);
    assert.equal((await request(port,'/_pulse/ready').result).status,200);
    evidence.phases.push({name:'saturation-and-retry-storm',offered:128,rejected:128,latencyMs:stats(rejected),effectsStarted:0,bodyBytes:19,
      healthyRouteAtCapacity:'503; one shared pool; no route priority',readiness:200});save();
    const cancelStart=performance.now();held[0].cancel();await held[0].result.catch(()=>{});
    await waitFor(host,s=>s.observation.ownedRequests===7,'cancel releases slot');
    const releasedMs=performance.now()-cancelStart, successes=[];
    for(let i=0;i<32;i++)successes.push(await request(port).result);
    assert(successes.every(r=>r.status===200&&r.body==='fixed'));
    evidence.phases.push({name:'healthy-progress-with-seven-held',cancelReleaseMs:releasedMs,completed:32,latencyMs:stats(successes)});
    for(const r of held.slice(1))r.cancel();await Promise.allSettled(held.map(r=>r.result));await idle(host);
    const close=await host.rpc('close');assert.equal(close.forced,false);
    s=await host.rpc('restart');port=s.address.port;assert.equal(s.generation,2);
    assert.equal((await request(port).result).status,200);await idle(host);
    evidence.phases.push({name:'clean-restart',generation:s.generation,close});
    // Real launcher, injected host transport. Completion and owner release are distinct.
    await host.rpc('inject');const stuck=Array.from({length:8},()=>request(port,'/fetch'));
    await waitFor(host,s=>s.observation.effects.pending===8,'uncooperative transports');
    const forced=await host.rpc('close');assert.equal(forced.forced,true);assert.equal(forced.pendingEffects,8);
    await Promise.allSettled(stuck.map(r=>r.result));
    await waitFor(host,s=>!s.activeRequests,'aborted handlers');
    s=await host.rpc('restart');port=s.address.port;assert.equal(s.generation,3);
    assert.equal(s.observation.ownedRequests,8);assert.equal((await request(port).result).status,503);
    await host.rpc('release-fetch');
    const bodies=await waitFor(host,s=>s.observation.effects.pending===0&&s.observation.cleanup.pending===8,'late body cleanup');
    assert.equal(bodies.observation.ownedRequests,8);assert.equal((await request(port).result).status,503);
    await host.rpc('release-body');await idle(host);
    assert.equal((await request(port).result).status,200);await idle(host);
    evidence.phases.push({name:'forced-restart-retains-unsettled-owners',forced,pendingBodies:8,blockedUntilSettlement:true,final:(await host.rpc('status')).observation});
    await host.rpc('close');save();
  }finally{await host.end();}
  // Separate finite-deadline case so held saturation doesn't depend on machine speed.
  const deadlines=child();try{
    const s=await deadlines.rpc('start',{target,buildDir:path.join(project,'dist-'+target),observe:true,maxDurationMs:250});
    const rows=await Promise.all(Array.from({length:8},()=>request(s.address.port,'/echo',{method:'POST',held:true}).result));
    assert(rows.every(r=>r.status===504));await idle(deadlines);
    assert.equal((await request(s.address.port).result).status,200);await idle(deadlines);
    const metrics=(await deadlines.rpc('status')).observation;assert.equal(metrics.deadlinesExceeded,8);
    evidence.phases.push({name:'deadline-release',count:8,latencyMs:stats(rows),metrics});await deadlines.rpc('close');evidence.status='passed';save();
    console.log(JSON.stringify({target,saturation:'passed'}));
  }finally{await deadlines.end();}
}
async function batch(port,count) {
  // Four fixed keys, one serial client per key. Every mutation deletes its key.
  const routes=[0,1,2,3].map(n=>(composed?'/api':'')+'/cycle/'+n);
  await Promise.all(routes.map(async(route,lane)=>{for(let i=lane;i<count;i+=4){const r=await request(port,route).result;assert.equal(r.status,200,r.body);assert.equal(r.body,'deleted');}}));
}
async function retain(target,observe,control=false) {
  const name=target+'-'+(control?'idle':observe?'observed':'unobserved'),host=child();
  const lane={status:'running',target,observe,control,points:[],requests:0};report.retention[name]=lane;save();
  try{
    const s=await host.rpc('start',{target,buildDir:path.join(project,'dist-'+target),observe,maxDurationMs:3000,secrets}),port=s.address.port;
    // Same warmup in all lanes, including idle control; no warmup attribution as leak.
    await batch(port,256);await idle(host);await delay(50);
    if(!quick&&target==='native')await host.rpc('heap',{file:path.join(output,name+'-before.heapsnapshot')});
    lane.points.push(await host.rpc('snapshot'));
    assert.equal(lane.points[0].codecBuilds,reuseCodecs&&target==='native'?1:0);
    for(let round=0;round<rounds;round++){
      const start=performance.now();if(!control){await batch(port,perRound);lane.requests+=perRound;}
      await idle(host);await delay(Math.max(50,roundMs-(performance.now()-start)));
      lane.points.push(await host.rpc('snapshot'));
      assert.equal(lane.points.at(-1).codecBuilds,lane.points[0].codecBuilds);
      assert.deepEqual(lane.points.at(-1).resources,lane.points[0].resources,'quiet resource drift');
      save();console.log(JSON.stringify({lane:name,round:round+1,heap:lane.points.at(-1).memory.heapUsed,requests:lane.requests}));
    }
    const first=lane.points[0],last=lane.points.at(-1),mid=lane.points[Math.floor(lane.points.length/2)];
    lane.delta=Object.fromEntries(Object.keys(first.memory).map(k=>[k,last.memory[k]-first.memory[k]]));
    lane.lateHeapDelta=last.memory.heapUsed-mid.memory.heapUsed;
    lane.elapsedMs=last.atMs-first.atMs;
    if(!quick&&target==='native'){
      await host.rpc('heap',{file:path.join(output,name+'-after.heapsnapshot')});
      lane.afterHeapSnapshot=await host.rpc('snapshot');
    }
    lane.close=await host.rpc('close');assert.equal(lane.close.forced,false);
    lane.status='passed';save();
  }finally{await host.end();}
}
function prepare() {
  fs.mkdirSync(path.join(project,'node_modules/@pulse-compute'),{recursive:true});fs.mkdirSync(path.join(project,'.pulse'));
  for(const entry of require(path.join(root,'release/pulse-release-manifest.json')).packages)
    fs.symlinkSync(path.join(root,entry.dir),path.join(project,'node_modules',entry.name),'dir');
  fs.symlinkSync(path.dirname(require.resolve('typescript/package.json')),path.join(project,'node_modules/typescript'),'dir');
  fs.writeFileSync(path.join(project,'package.json'),JSON.stringify({private:true,dependencies:Object.fromEntries(require(path.join(root,'release/pulse-release-manifest.json')).packages.map(p=>[p.name,require(path.join(root,p.dir,'package.json')).version]))}));
  let source=`import {Pulse} from '@pulse-compute/pulse';const app=new Pulse({auto:true});
app.get('/hello',async ctx=>{const value=await ctx.config.get('name');return ctx.text(value||'');});
app.post('/echo',async ctx=>ctx.text(await ctx.req.text()));
app.get('/fetch',async ctx=>{const url=await ctx.config.get('origin');const body=await ctx.fetch(url||'').text();return ctx.text(body);});
${[0,1,2,3].map(n=>`app.get('/cycle/${n}',async ctx=>{const result=await ctx.kv<{value:string}>('fixed').insertIfAbsent('slot-${n}',{value:'bounded'});if(result.status!=='stored')return ctx.text(result.status,{status:503});const read=await ctx.kv<{value:string}>('fixed').getVersioned('slot-${n}');if(read.status!=='found'||read.value.value!=='bounded')return ctx.text('wrong',{status:500});const deleted=await ctx.kv('fixed').delete('slot-${n}');return ctx.text(deleted.status);});`).join('\n')}
export default app;`;
  if(composed){
    require('../stab03/fixture.cjs').write(project,{...keys.publicKey.export({format:'jwk'}),kid:'fixture'});
    const original=fs.readFileSync(path.join(project,'app.ts'),'utf8');
    const routes=source.slice(source.indexOf("app.get('/hello'"),source.indexOf('export default app;')).replaceAll("'/cycle/","'/api/cycle/");
    source=original.replace('app.error(',routes+'\napp.error(');
  }
  fs.writeFileSync(path.join(project,'app.ts'),source);
  fs.writeFileSync(path.join(project,'.pulse/config.ts'),`import {defineConfig} from '@pulse-compute/pulse';export default defineConfig((_scope)=>({pulse:{entry:'app.ts',strict:false${composed?",schema:'schemas.ts',crypto:['HS256','RS256']":''}},native:{host:'node',target:'native',outDir:'dist-native'},javascript:{host:'node',target:'javascript',outDir:'dist-javascript'}}));`);
  report.applicationSha256=hash(source);report.builds={};
  for(const target of (composed?['native']:['native','javascript'])){
    const log=execFileSync(process.execPath,[path.join(root,'wasm/packages/cli/bin/pulse.js'),'build','--profile',target,'--json'],{cwd:project,encoding:'utf8',timeout:90000,maxBuffer:8*1024*1024});
    fs.writeFileSync(path.join(output,'build-'+target+'.json'),log);const built=JSON.parse(log);assert.equal(built.status,'built');
    report.builds[target]={reportSha256:hash(log),manifestSha256:hash(fs.readFileSync(path.join(project,'dist-'+target,'pulse-build.json')))};
  }
  save();
}
const deadline=setTimeout(()=>{for(const child of children)child.kill('SIGKILL');report.status='failed';report.error='Whole investigation deadline';save();process.exitCode=1;},600000);
(async()=>{
  prepare();if(!composed)for(const target of ['native','javascript'])await saturate(target);
  // Memory is per child. Paired lanes share the host; timings are not a throughput benchmark.
  await Promise.all([retain('native',false),retain('native',true),retain('native',true,true)]);
  if(!composed)await Promise.all([retain('javascript',false),retain('javascript',true)]);
  report.status='passed';save();console.log(JSON.stringify({status:'passed',output}));
})().catch(error=>{report.status='failed';report.error=error.stack;save();console.error(error);process.exitCode=1;})
  .finally(()=>{clearTimeout(deadline);for(const child of children)child.kill();});
