'use strict';
// Run with node wasm/test/kv/binary-kv.cjs <installed-consumer-root>.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

const consumer = resolve(process.argv[2] || '.');
const modules = join(consumer, 'node_modules/@pulse-compute');
const testing = join(modules, 'provider-fastly/src/testing');
const { createConditionalKvAuthority } = require(join(testing, 'conditional-kv-host.js'));
const { executeFastlyNativePlatformCapabilities: run } = require(join(testing, 'native-platform-capabilities-host.js'));
const cwd = mkdtempSync(join(consumer, 'binary-kv-'));
try {
  mkdirSync(join(cwd, '.pulse'));
  const config = `
import { defineConfig } from '@pulse-compute/pulse'
export default defineConfig(scope => ({
  pulse: { entry: 'app.ts', defaultProfile: 'proof', strict: true },
  proof: { host: 'fastly', target: 'native', outDir: 'out',
    fastly: { build: { name: 'bytes' }, bindings: { kv: { images: 'images' } } } }
}))
`;
  const configFile = join(cwd, '.pulse/config.ts');
  writeFileSync(configFile, config);
  writeFileSync(join(cwd, 'app.ts'), `
import { Pulse } from '@pulse-compute/pulse'
const app = new Pulse({auto:true})
app.get('/', async ctx => {
  const pair = await ctx.parallel({
    first: ctx.kv('images').getBytes('key'),
    second: ctx.kv('images').getBytes('other')
  })
  const x = pair.first
  if (x.status === 'not-found') return ctx.text('miss', {status:404})
  if (x.status !== 'found' || pair.second.status === 'failed')
    return ctx.text('failed', {status:503})
  return ctx.response({status:200, body:x.value, headers:[
    ['content-type','application/octet-stream'], ['content-length',''+x.value.byteLength]
  ]})
})
export default app
`);
  const build = () => execFileSync(process.execPath, [join(modules, 'cli/bin/pulse.js'), 'build', '--json'], { cwd, stdio: 'pipe' });
  build();
  const wasm = readFileSync(join(cwd, 'out/bin/main.wasm'));
  for (const [size, other, status] of [
    [-1, 0, 404], [0, 0, 200], [1, 0, 200], [777, 500, 200],
    [65536, 0, 200], [65537, 0, 503], [32768, 32768, 200], [32768, 32769, 503]
  ]) {
    const authority = createConditionalKvAuthority(() => 0);
    const bytes = Buffer.alloc(Math.max(0, size));
    for (let i = 0; i < size; i++) bytes[i] = (255 - i) & 255;
    if (size >= 0) authority.seed('images', 'key', bytes);
    authority.seed('images', 'other', Buffer.alloc(other, 42));
    const { response, kvEvidence } = run(wasm, {
      request: { method: 'GET', url: 'https://assets.test/', path: '/', headers: [], body: '' },
      conditionalKv: { authority }
    });
    assert.equal(kvEvidence.pending.size, 0);
    assert.equal(response.status, status);
    if (status === 200) {
      assert.deepEqual(response.bodyBytes, bytes);
      assert.equal(new Headers(response.headers).get('content-length'), String(size));
    }
  }
  for (const [host, target] of [['node', 'native'], ['node', 'javascript'], ['fastly', 'javascript']]) {
    const profile = {host, target, outDir:'out'};
    if (host === 'fastly') profile.fastly = {bindings:{kv:{images:'images'}}};
    writeFileSync(configFile, config.slice(0, config.indexOf('  proof:')) + '  proof: ' + JSON.stringify(profile) + '\n}))\n');
    assert.throws(build, error => JSON.parse(error.stderr.length ? error.stderr : error.stdout).error.code === 'PULSE_PROVIDER_CAPABILITY_UNSUPPORTED');
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
