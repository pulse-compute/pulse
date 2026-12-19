'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), http = require('node:http');
const { execFileSync, fork } = require('node:child_process');
const root = path.resolve(__dirname, '../../../..');
const output = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || path.join(require('node:os').tmpdir(), 'pulse-memory-attribution-' + Date.now()));
const quick = process.argv.includes('--quick'), reclaim = process.argv.includes('--reclaim');
assert.ok(!fs.existsSync(output), 'Keep prior attempts; choose a fresh output directory');
fs.mkdirSync(output, { recursive: true });
const project = path.join(output, 'consumer'), hash = value => crypto.createHash('sha256').update(value).digest('hex');
const secrets = { INGRESS_KEY: crypto.randomBytes(32).toString('hex') };
const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const now = Math.floor(Date.now() / 1000);
const token = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture' })).toString('base64url') + '.' + Buffer.from(JSON.stringify({ iss: 'composed-fixture', aud: 'consumer', sub: 'reader', iat: now - 60, exp: now + 3600 })).toString('base64url');
const bearer = 'Bearer ' + token + '.' + crypto.sign('sha256', Buffer.from(token), keys.privateKey).toString('base64url');
const report = { version: 'pulse.memory-attribution.v1', status: 'running', quick, reclaim, node: process.version,
  sourceRevision: execFileSync('git', ['rev-parse','HEAD'], {cwd:root,encoding:'utf8'}).trim(),
  workingDiffSha256: hash(execFileSync('git',['diff','HEAD'],{cwd:root})),
  harness: Object.fromEntries(['run.cjs','child.cjs','fixture.cjs','allocator.c'].map(p=>[p,hash(fs.readFileSync(path.join(__dirname,p)))])),
  runtimeSha256: hash(fs.readFileSync(path.join(root,'wasm/packages/host-runtime/src/runtime/canonical-native-host.js'))),
  method: 'Current production constructor-first; fixed-key composed HTTP workload, Linux mappings, glibc totals, V8 spaces/code, separate heap and sampled-allocation controls; no latency or memory-bound claim', lanes: {} };
const save = () => fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2)+'\n');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms)), children = new Set();
function child(mode) {
  const proc = fork(path.join(__dirname, 'child.cjs'), [path.join(output, 'allocator.node')], { cwd: project, execArgv: ['--expose-gc'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  children.add(proc); let sequence = 0, stderr = ''; const pending = new Map();
  proc.stderr.on('data', d => { stderr = (stderr + d).slice(-8192); });
  proc.on('message', m => { const p = pending.get(m.id); if (!p) return; pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(Error(m.error)) : p.resolve(m.result); });
  proc.on('exit', (code, signal) => { children.delete(proc); for (const p of pending.values()) { clearTimeout(p.timer); p.reject(Error(`child ${code}/${signal}: ${stderr}`)); } pending.clear(); });
  return { rpc(op, data = {}) { return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { pending.delete(id); proc.kill(); reject(Error('RPC timeout: ' + op)); }, 30000); pending.set(id, { resolve, reject, timer }); proc.send({ id, op, ...data }); }); },
    async end() { if (proc.connected) proc.disconnect(); await new Promise(resolve => proc.exitCode !== null ? resolve() : proc.once('exit', resolve)); } };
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
function delta(before, after) { return { cpuMs: (after.cpu.user + after.cpu.system - before.cpu.user - before.cpu.system) / 1000,
  memory: Object.fromEntries(Object.keys(before.memory).map(k => [k, after.memory[k] - before.memory[k]])) }; }

async function lane(name, { heaps = false, sampled = false, idle = false } = {}) {
  const host = child(name), row = { status:'running', heaps, sampled, idle, requests:0, points:[] };
  report.lanes[name] = row; save();
  try {
    const s = await host.rpc('start',{buildDir:path.join(project,'dist'),secrets});
    row.runtime = s.runtime;
    await batch(s.address.port,8,quick?16:256);
    if (heaps) await host.rpc('heap',{file:path.join(output,name+'-before.heapsnapshot')});
    if (sampled) row.sampling = await host.rpc('sample-start');
    row.points.push(await host.rpc('snapshot')); save();
    for(let round=0;round<(quick?2:18);round++) {
      const start=performance.now();
      if (!idle) { await batch(s.address.port,8,quick?32:512); row.requests+=quick?32:512; }
      await delay(Math.max(50,(quick||reclaim?50:10000)-(performance.now()-start)));
      row.points.push(await host.rpc('snapshot'));
      assert.deepEqual(row.points.at(-1).resources,row.points[0].resources,'quiet resource drift');
      save(); console.log(JSON.stringify({lane:name,round:round+1,requests:row.requests,heap:row.points.at(-1).memory.heapUsed,rss:row.points.at(-1).memory.rss}));
    }
    if (sampled) await host.rpc('sample-stop',{file:path.join(output,name+'-allocations.json')});
    if (heaps) { await host.rpc('heap',{file:path.join(output,name+'-after.heapsnapshot')}); row.afterSnapshot=await host.rpc('snapshot'); }
    await delay(quick?100:15000); row.afterIdle=await host.rpc('snapshot');
    if(heaps) await host.rpc('heap',{file:path.join(output,name+'-idle.heapsnapshot')});
    row.close=await host.rpc('close'); assert.equal(row.close.forced,false);
    row.afterClose=await host.rpc('snapshot');
    if(heaps) await host.rpc('heap',{file:path.join(output,name+'-closed.heapsnapshot')});
    row.beforeTrim=await host.rpc('snapshot');
    if(reclaim){row.reclaim=await host.rpc('reclaim');row.afterReclaim=await host.rpc('snapshot');}
    row.trim=await host.rpc('trim'); row.afterTrim=await host.rpc('snapshot');
    row.status='passed'; save();
  } finally { await host.end(); }
}
const deadline=setTimeout(()=>{for(const proc of children)proc.kill('SIGKILL');report.status='failed';report.error='Whole probe deadline';save();process.exitCode=1;},600000);
(async()=>{
  const includeOption=process.argv.find(arg=>arg.startsWith('--node-include='));
  const include=includeOption ? includeOption.slice('--node-include='.length) : path.resolve(process.execPath,'../../include/node');
  assert.ok(fs.existsSync(path.join(include,'node_api.h')),'Node distribution headers required');
  execFileSync('cc',['-shared','-fPIC','-O2','-Wall','-Wextra','-Wno-unused-parameter','-I'+include,path.join(__dirname,'allocator.c'),'-o',path.join(output,'allocator.node')],{timeout:30000});
  report.allocator={sourceSha256:hash(fs.readFileSync(path.join(__dirname,'allocator.c'))),binarySha256:hash(fs.readFileSync(path.join(output,'allocator.node'))),compiler:execFileSync('cc',['--version'],{encoding:'utf8'}).split('\n')[0]};
  require('./fixture.cjs')({root,output,project,keys,report,hash,save});
  if(reclaim) await lane('plain');
  else await Promise.all([lane('plain'),lane('heap',{heaps:true}),lane('sampled',{sampled:true}),lane('idle',{heaps:true,idle:true})]);
  report.status='passed';save();console.log(JSON.stringify({status:'passed',output}));
})().catch(error=>{report.status='failed';report.error=error.stack;save();console.error(error);process.exitCode=1;})
.finally(()=>{clearTimeout(deadline);for(const proc of children)proc.kill();});
