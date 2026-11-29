'use strict';
// Local implementation regression; the public packed-consumer fixture stays independent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const fixtureRequire = createRequire(path.resolve('package.json'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const toolsPath = fixtureRequire.resolve('@pulse-compute/wasm-schema-json/compiler/canonical-schema-codecs');
const tools = require(toolsPath);
const originalFactory = tools.createCanonicalSchemaCodecs;
const codecs = [];
require.cache[toolsPath].exports = { ...tools, createCanonicalSchemaCodecs(...args) {
  const result = originalFactory(...args);
  codecs.push(result);
  return result;
} };
// Intercept only to observe object identity; all compilation/execution remains real.
const hostPath = fixtureRequire.resolve('@pulse-compute/wasm-host-runtime/runtime/canonical-native-host');
const host = require(hostPath);
const observedHost = { ...host };
require.cache[hostPath].exports = observedHost;
let preflights = 0, executions = 0;
for (const name of ['instantiateCanonicalNativeModule', 'executeCanonicalNativeModule']) {
  const original = host[name];
  observedHost[name] = (build, options) => {
    assert.ok(codecs.includes(options.schemaCodecs), 'execution must use a build-owned codec');
    assert.equal(options.schemaCodecs.registry.codecTableHash, build.plan.schemas.registry.codecTableHash);
    if (name === 'instantiateCanonicalNativeModule') preflights++; else executions++;
    return original(build, options);
  };
}
const { createNodeLauncher } = fixtureRequire('@pulse-compute/provider-node/server');
const launchers = [];
function make(options) {
  const launcher = createNodeLauncher(options);
  launchers.push(launcher);
  return launcher;
}
function request(port, body, route = '/roundtrip') {
  let req;
  const result = new Promise((resolve, reject) => {
    req = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', agent: false }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', value => { body += value; });
      res.on('error', reject); res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject); req.setTimeout(5000, () => req.destroy(Error('schema request timeout')));
    req.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  result.catch(() => {});
  return { result, cancel: () => req.destroy() };
}
async function waitFor(predicate) {
  for (let i = 0; i < 400; i++) { if (predicate()) return; await delay(5); }
  assert.fail('schema fixture state timeout');
}
let upstream;
async function main() {
  fs.mkdirSync('src', { recursive: true }); fs.mkdirSync('.pulse', { recursive: true });
  const cli = path.resolve('node_modules/@pulse-compute/cli/bin/pulse.js');
  for (const type of ['number', 'string']) {
    fs.writeFileSync('.pulse/config.ts', `import {defineConfig} from '@pulse-compute/pulse'; export default defineConfig((_scope)=>({pulse:{entry:'src/index.ts',schema:'src/schemas.ts',strict:false},local:{host:'node',target:'native',outDir:'codecs-${type}'}}));`);
    fs.writeFileSync('src/schemas.ts', `import {defineSchemaRegistry,schema} from '@pulse-compute/pulse/schema'; interface Value {n:${type}}; export default defineSchemaRegistry({schemas:{'app.Value':schema<Value>()}});`);
    fs.writeFileSync('src/index.ts', `import {Pulse} from '@pulse-compute/pulse'; const app=new Pulse({auto:true});
      app.post('/roundtrip',async ctx=>{const value=await ctx.req.json('app.Value');const origin=await ctx.config.get('origin');const fetched=await ctx.fetch(origin ?? 'http://invalid/').text();return ctx.json(value,{schema:'app.Value'});});
      app.post('/bad-output',async ctx=>{const value=await ctx.config.get('bad');return ctx.json({n:value},{schema:'app.Value'});});
      export default app;`);
    const output = execFileSync(process.execPath, [cli, 'build', '--profile', 'local', '--json'], { timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
    assert.equal(JSON.parse(output).status, 'built');
  }
  fs.rmSync('src', { recursive: true }); fs.rmSync('.pulse', { recursive: true });
  let hold = false, pending = 0, peak = 0;
  upstream = http.createServer((_req, res) => {
    pending++; peak = Math.max(peak, pending);
    const timer = setTimeout(() => res.end('done'), hold ? 10000 : 40);
    res.once('close', () => { pending--; clearTimeout(timer); });
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const base = { target: 'native', port: 0, networkFetch: true, maxConcurrentRequests: 16, maxDurationMs: 2000,
    shutdownTimeoutMs: 100, config: { origin: `http://127.0.0.1:${upstream.address().port}`, bad: 'invalid-number' } };
  const options = type => ({ ...base, buildDir: path.resolve('codecs-' + type) });
  const number = make(options('number')), string = make(options('string'));
  assert.equal(codecs.length, 2); assert.equal(preflights, 2);
  assert.notEqual(codecs[0], codecs[1]); assert.notEqual(codecs[0].codecTableHash, codecs[1].codecTableHash);
  assert.deepEqual(codecs[0].ids, codecs[1].ids);
  const snapshots = codecs.map(codec => JSON.stringify(codec.registry));
  let numberPort = (await number.start()).address.port;
  const stringPort = (await string.start()).address.port;
  const valid = Array.from({ length: 8 }, (_, n) => Promise.all([
    request(numberPort, { n, ignored: 'project me out' }).result.then(r => assert.deepEqual(r, { status: 200, body: JSON.stringify({ n }) })),
    request(stringPort, { n: String(n), ignored: true }).result.then(r => assert.deepEqual(r, { status: 200, body: JSON.stringify({ n: String(n) }) }))
  ]));
  const invalid = [request(numberPort, { n: 'wrong' }), request(stringPort, { n: 42 }), request(numberPort, '{'), request(stringPort, {})];
  // The launcher sanitizes unhandled schema failures to 500; author error handlers may map them.
  await Promise.all([...valid, ...invalid.map(r => r.result.then(value => assert.deepEqual(value, { status: 500, body: 'Internal Server Error' })))]);
  assert.ok(peak > 1, 'requests must overlap across an effect suspension');
  assert.equal((await request(numberPort, {}, '/bad-output').result).status, 500);
  assert.deepEqual(await request(numberPort, { n: 91 }).result, { status: 200, body: '{"n":91}' });
  assert.equal(codecs.length, 2, 'requests must not generate codecs');
  // Cancellation and deadline after schema decode cannot poison another invocation.
  hold = true;
  const cancelled = request(numberPort, { n: 92 });
  await waitFor(() => number.status().observation.effects.pending === 1);
  cancelled.cancel(); await cancelled.result.catch(() => {});
  await waitFor(() => number.status().observation.ownedRequests === 0);
  const deadline = make({ ...options('number'), maxDurationMs: 100 });
  const deadlinePort = (await deadline.start()).address.port;
  assert.equal((await request(deadlinePort, { n: 93 }).result).status, 504);
  await waitFor(() => deadline.status().observation.ownedRequests === 0);
  assert.equal(codecs.length, 3); assert.notEqual(codecs[0], codecs[2], 'even equal builds are launcher-scoped');
  hold = false;
  assert.deepEqual(await request(numberPort, { n: 94 }).result, { status: 200, body: '{"n":94}' });
  await number.close();
  // Restart retains the admitted snapshot, without rereading the directory or regenerating codecs.
  fs.renameSync('codecs-number', 'codecs-number-moved');
  numberPort = (await number.start()).address.port;
  assert.equal(number.status().generation, 2);
  assert.deepEqual(await request(numberPort, { n: 95 }).result, { status: 200, body: '{"n":95}' });
  assert.equal(codecs.length, 3); assert.equal(preflights, 3);
  assert.deepEqual(codecs.slice(0, 2).map(codec => JSON.stringify(codec.registry)), snapshots);
  // Integrity admission still precedes codec generation, and no public injection option exists.
  const moved = { ...base, buildDir: path.resolve('codecs-number-moved') };
  assert.throws(() => make({ ...moved, schemaCodecs: codecs[1] }), /Unknown Node launcher option/);
  const manifest = JSON.parse(fs.readFileSync('codecs-number-moved/pulse-build.json'));
  for (const [file, pattern] of [[manifest.portable.plan, /plan hash mismatch/], [manifest.portable.wasm.file, /Wasm hash mismatch/], [manifest.portable.packageRealizationArtifacts.file, /package artifact hash mismatch/]]) {
    if (!file) continue;
    const absolute = path.join(moved.buildDir, file), bytes = fs.readFileSync(absolute);
    try {
      if (file === manifest.portable.wasm.file) fs.writeFileSync(absolute, Buffer.concat([bytes, Buffer.from([0])]));
      else if (file === manifest.portable.plan) { const plan = JSON.parse(bytes); plan.planHash = 'invalid'; fs.writeFileSync(absolute, JSON.stringify(plan)); }
      else fs.writeFileSync(absolute, '[{}]');
      assert.throws(() => make(moved), pattern);
    } finally { fs.writeFileSync(absolute, bytes); }
    assert.equal(codecs.length, 3);
  }
  console.log(JSON.stringify({ test: 'node-build-schema-codecs', status: 'passed', codecBuilds: codecs.length, preflights, executions, peakUpstreamRequests: peak }));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await Promise.all(launchers.map(launcher => launcher.close()));
  if (upstream) { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); }
});
