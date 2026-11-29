'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), http = require('node:http');
const { execFileSync, fork } = require('node:child_process');
const root = path.resolve(__dirname, '../../../..');
const output = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || path.join(require('node:os').tmpdir(), 'pulse-native-setup-' + Date.now()));
const quick = process.argv.includes('--quick'), retention = process.argv.includes('--retention');
assert.ok(!fs.existsSync(output), 'Keep prior attempts; choose a fresh output directory');
fs.mkdirSync(output, { recursive: true });
const project = path.join(output, 'consumer'), hash = value => crypto.createHash('sha256').update(value).digest('hex');
const secrets = { INGRESS_KEY: crypto.randomBytes(32).toString('hex') };
const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const now = Math.floor(Date.now() / 1000);
const token = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture' })).toString('base64url') + '.' + Buffer.from(JSON.stringify({ iss: 'composed-fixture', aud: 'consumer', sub: 'reader', iat: now - 60, exp: now + 3600 })).toString('base64url');
const bearer = 'Bearer ' + token + '.' + crypto.sign('sha256', Buffer.from(token), keys.privateKey).toString('base64url');
const report = { version: 'pulse.native-setup-profile.v1', status: 'running', node: process.version, platform: process.platform, arch: process.arch, quick, retention,
  sourceRevision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  workingDiffSha256: hash(execFileSync('git', ['diff', 'HEAD'], { cwd: root })),
  harness: Object.fromEntries(['run.cjs', 'child.cjs', 'instrument.cjs'].map(p => [p, hash(fs.readFileSync(path.join(__dirname, p)))])),
  runtimeSha256: hash(fs.readFileSync(path.join(root, 'wasm/packages/host-runtime/src/runtime/canonical-native-host.js'))),
  method: 'Source-workspace Node production HTTP launcher; one exact composed build per run; source-guarded child-only historical explicit-validation baseline versus constructor-first and module reuse', trials: [], retentionLanes: {} };
const save = () => fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms)), children = new Set();
function child(mode) {
  const proc = fork(path.join(__dirname, 'child.cjs'), [mode], { cwd: project, execArgv: ['--expose-gc'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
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
async function trial(mode, concurrency, count) {
  const host = child(mode), row = { mode, concurrency, count, status: 'running' }; report.trials.push(row); save();
  try {
    const s = await host.rpc('start', { buildDir: path.join(project, 'dist'), secrets });
    await batch(s.address.port, concurrency, quick ? 16 : 128);
    const before = await host.rpc('reset'), start = performance.now();
    row.latencyMs = await batch(s.address.port, concurrency, count); row.elapsedMs = performance.now() - start;
    const after = await host.rpc('snapshot'); row.delta = delta(before, after); row.metrics = after.metrics;
    if (mode.includes('profile')) assert.equal(row.metrics.instance.count, count);
    if (mode.startsWith('reuse')) for (const name of ['validate', 'module', 'abi', 'hash']) assert.ok(!row.metrics[name], name + ' repeated');
    if (mode === 'constructor-profile') { assert.ok(!row.metrics.validate); for (const name of ['module','abi','hash']) assert.equal(row.metrics[name].count, count); }
    if (mode === 'profile') for (const name of ['validate', 'module', 'abi', 'hash']) assert.equal(row.metrics[name].count, count);
    assert.equal((await host.rpc('close')).forced, false); row.status = 'passed'; save(); console.log(JSON.stringify(row));
  } finally { await host.end(); }
}
async function retain(mode, idle = false) {
  const host = child(mode), name = idle ? 'idle' : mode, lane = { mode, idle, status: 'running', requests: 0, points: [] };
  report.retentionLanes[name] = lane; save();
  try {
    const s = await host.rpc('start', { buildDir: path.join(project, 'dist'), secrets });
    await batch(s.address.port, 8, 256);
    await host.rpc('heap', { file: path.join(output, name + '-before.heapsnapshot') });
    lane.points.push(await host.rpc('reset'));
    for (let round = 0; round < 18; round++) {
      const start = performance.now(); if (!idle) { await batch(s.address.port, 8, 512); lane.requests += 512; }
      await delay(Math.max(50, 10000 - (performance.now()-start)));
      lane.points.push(await host.rpc('snapshot'));
      assert.deepEqual(lane.points.at(-1).resources, lane.points[0].resources);
      save(); console.log(JSON.stringify({ lane: name, round: round+1, requests: lane.requests, heap: lane.points.at(-1).memory.heapUsed }));
    }
    lane.delta = delta(lane.points[0], lane.points.at(-1));
    lane.lateHeapDelta = lane.points.at(-1).memory.heapUsed - lane.points[9].memory.heapUsed;
    await host.rpc('heap', { file: path.join(output, name + '-after.heapsnapshot') });
    lane.afterHeapSnapshot = await host.rpc('snapshot');
    assert.equal((await host.rpc('close')).forced, false); lane.status = 'passed'; save();
  } finally { await host.end(); }
}
function prepare() {
  fs.mkdirSync(path.join(project, 'node_modules/@pulse-compute'), { recursive: true });
  for (const p of require(path.join(root, 'release/pulse-release-manifest.json')).packages) fs.symlinkSync(path.join(root, p.dir), path.join(project, 'node_modules', p.name), 'dir');
  fs.symlinkSync(path.dirname(require.resolve('typescript/package.json')), path.join(project, 'node_modules/typescript'), 'dir');
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ private: true, dependencies: Object.fromEntries(require(path.join(root, 'release/pulse-release-manifest.json')).packages.map(p => [p.name, require(path.join(root, p.dir, 'package.json')).version])) }));
  require('../stab03/fixture.cjs').write(project, { ...keys.publicKey.export({ format: 'jwk' }), kid: 'fixture' });
  const file = path.join(project, 'app.ts');
  const routes = Array.from({ length: 16 }, (_, n) => `app.get('/api/cycle/${n}',async ctx=>{const result=await ctx.kv<{value:string}>('fixed').insertIfAbsent('slot-${n}',{value:'bounded'});if(result.status!=='stored')return ctx.text(result.status,{status:503});const read=await ctx.kv<{value:string}>('fixed').getVersioned('slot-${n}');if(read.status!=='found'||read.value.value!=='bounded')return ctx.text('wrong',{status:500});const deleted=await ctx.kv('fixed').delete('slot-${n}');return ctx.text(deleted.status);});`).join('\n');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('app.error(', routes + '\napp.error('));
  fs.writeFileSync(path.join(project, '.pulse/config.ts'), `import {defineConfig} from '@pulse-compute/pulse';export default defineConfig((_scope)=>({pulse:{entry:'app.ts',schema:'schemas.ts',strict:false,crypto:['HS256','RS256']},local:{host:'node',target:'native',outDir:'dist'}}));`);
  const log = execFileSync(process.execPath, [path.join(root, 'wasm/packages/cli/bin/pulse.js'), 'build', '--profile', 'local', '--json'], { cwd: project, encoding: 'utf8', timeout: 90000, maxBuffer: 8*1024*1024 });
  fs.writeFileSync(path.join(output, 'build.json'), log); assert.equal(JSON.parse(log).status, 'built');
  const manifest = JSON.parse(fs.readFileSync(path.join(project, 'dist/pulse-build.json')));
  report.build = { manifestSha256: hash(fs.readFileSync(path.join(project, 'dist/pulse-build.json'))), wasmSha256: manifest.portable.wasm.sha256, wasmBytes: manifest.portable.wasm.bytes, applicationSha256: hash(fs.readFileSync(file)) }; save();
}
const deadline = setTimeout(() => { for (const child of children) child.kill('SIGKILL'); report.status='failed'; report.error='Whole probe deadline'; save(); process.exitCode=1; }, 600000);
(async () => {
  prepare();
  if (retention) await Promise.all([retain('baseline'), retain('constructor'), retain('reuse'), retain('baseline', true)]);
  else {
    for (const concurrency of (quick ? [8] : [1,8,16])) for (const mode of ['baseline','constructor','reuse','reuse','constructor','baseline']) await trial(mode, concurrency, quick ? 32 : 512);
    for (const mode of ['profile','constructor-profile','reuse-profile']) await trial(mode, 8, quick ? 32 : 1024);
  }
  report.status='passed'; save(); console.log(JSON.stringify({ status: 'passed', output }));
})().catch(error => { report.status='failed'; report.error=error.stack; save(); console.error(error); process.exitCode=1; })
.finally(() => { clearTimeout(deadline); for (const child of children) child.kill(); });
