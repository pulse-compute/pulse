'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const contract = require('../../packages/contracts/src/provider/host-extension');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const { assertExactProviderNative } = require('../../../packages/provider-fastly/src/build/canonical-target');
const check = require('../support/bounded-cache-host.cjs');
const bounded = require('../fixtures/returning-cache-bounded/create.cjs');
const createFixture = require('../support/cache-text-fixture.cjs');

function compile({ plan, options }, duration = 2000, lifecycleServices = []) {
  const rows = adapter.policy(adapter.select(plan, options), []).contributions;
  const returningSha256 = contract.returning.grant(rows);
  assert.equal(returningSha256, rows.some(row => row.definition.operation === 'cancel')
    ? '729bc1039ee99e77225902242cbdfb1d1a04ad7b5bf2611918dfd0d2cdfdc63f'
    : 'fe3f9021d209782ef48b0d651f73672b709991cd0d1ef443d5748a92cb0a304b');
  const lookup = rows.find(row => row.definition.operation === 'lookup');
  assert.deepEqual(lookup.definition.wait, bounded.wait);
  const bindings = { returningSha256, backends: { 'https://origin.test': 'origin' } };
  const native = platform.compileFastlyNativePlatformCapabilitiesPlan(plan, { ...options, bindings, maxDurationMs: duration, lifecycleServices });
  assertExactProviderNative(native, bindings);
  const cache = WebAssembly.Module.imports(new WebAssembly.Module(native.wasm))
    .filter(row => row.module === 'fastly_cache').map(row => row.name);
  for (const name of ['transaction_lookup_async', 'cache_busy_handle_wait', 'close_busy']) assert(cache.includes(name));
  assert(!cache.includes('transaction_lookup'));
  console.log(JSON.stringify({ duration, wait: bounded.wait, returningSha256, wasm: native.manifest.wasm.sha256 }));
  return native;
}

function competition(fx) {
  // The two backend calls only synchronize requests in the Viceroy test.
  // No content comes from them. Every publication uses the same fixed bytes.
  return fx.compile(`
    const path = ctx.req.path;
    const key = 'public:v1:en:home:highlight:text:small:' + ctx.req.header('x-case');
    if (path === '/join') {
      const start = await ctx.fetch('https://origin.test/join').text();
      if (start !== 'ok') return ctx.text('bad join');
    }
    const found = await lookup(ctx, key);
    if (found.status === 'hit') {
      if (found.text !== 'Featured') return ctx.text('corrupt', { status: 502 });
      return ctx.text('hit');
    }
    if (found.status === 'error') return ctx.text(found.code, { status: 503 });
    if (found.status !== 'miss') return ctx.text(found.status);
    if (path === '/hold' || path === '/release') {
      const gate = await ctx.fetch('https://origin.test/gate').text();
      if (gate !== 'ok') return ctx.text('bad gate');
    }
    if (path === '/early') return ctx.text('early');
    if (path === '/release' || path === '/cancel') {
      const stopped = await cancel(ctx, key, found.claim);
      return ctx.text(stopped.status);
    }
    if (path === '/wrong') {
      const wrong = await fill(ctx, key + 'x', found.claim, 'other', 30);
      if (wrong.code !== 'claim') return ctx.text('bad claim');
    }
    const saved = await fill(ctx, key, found.claim, 'Featured', 30);
    if (path === '/duplicate') {
      const stale = await cancel(ctx, key, found.claim);
      return ctx.text(saved.status + '/' + stale.code);
    }
    return ctx.text(saved.status);`);
}

function examples(fx) {
  const files = ['optional', 'required'].map(kind => {
    const file = path.join(fx.root, kind + '.ts');
    fs.copyFileSync(path.resolve(__dirname, '../fixtures/returning-cache-bounded', kind + '.ts'), file);
    return file;
  });
  const negative = path.join(fx.root, 'no-claim.ts');
  fs.writeFileSync(negative, `import { lookup, cancel } from '${fx.name}';
    async function verify(ctx: object, key: string) {
      const value = await lookup(ctx, key);
      if (value.status === 'timeout' || value.status === 'skipped') {
        // @ts-expect-error An abandoned lookup has no authority to cancel.
        return cancel(ctx, key, value.claim);
      }
      if (value.status === 'miss') return cancel(ctx, key, value.claim);
    }`);
  const program = ts.createProgram([...files, negative], {
    strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: { '@pulse-compute/runtime': [path.resolve(__dirname, '../../../packages/runtime/src/index.d.ts')] }
  });
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => d.messageText), []);
  return files;
}

async function main() {
  require('./assert-fastly-s3-read-budget.cjs')();
  const fx = createFixture(bounded);
  try {
    await require('./assert-fastly-returning-bounded-faults.cjs')(fx, compile);
    require('./assert-fastly-returning-placement.cjs')(fx, compile);
    const hit = 'start select acquire state length body read read read read readerClose close';
    const owner = 'start select acquire state ';
    const publish = owner + 'insert write publish close';
    for (const file of examples(fx)) {
      const native = compile(fx.compileSource(fs.readFileSync(file, 'utf8')));
      const optional = path.basename(file) === 'optional.ts';
      const content = optional ? 'Home / Featured' : 'Featured';
      const soft = optional ? [200, 'Home'] : [503, 'Unavailable'];
      check(native, { leader: 'hold' }, ...soft, 'start select drop');
      check(native, { prior: 1800 }, ...soft, '');
      check(native, { dispatch: 150 }, ...soft, 'start drop');
      check(native, { leader: 'fill' }, 200, content, hit);
      check(native, { leader: 'cancel' }, 200, content, publish);
      check(native, { leader: 'fill', value: 'Poisoned' }, 502, 'Invalid value', hit);
    }
    const race = compile(competition(fx));
    check(race, { leader: 'hold' }, 200, 'timeout', 'start select drop');
    check(race, { prior: 1800 }, 200, 'skipped', '');
    check(race, { path: '/early' }, 200, 'early', owner + 'cancel close');
    check(race, { path: '/cancel' }, 200, 'cancelled', owner + 'cancel close');
    check(race, { path: '/wrong' }, 200, 'filled', publish);
    check(race, { path: '/duplicate', leader: 'cancel' }, 200, 'filled/claim', publish);
    const stress = compile(competition(fx), 1000);
    check(stress, { prior: 800 }, 200, 'skipped', '');
    check(stress, { prior: 550, leader: 'hold' }, 200, 'timeout', 'start select drop');
    console.log('ok - BOUND-03A bounded external lookup, omission, required failure and one-use ownership');
    if (process.env.PULSE_VICEROY_BIN) await require('./assert-fastly-returning-bounded-competition.cjs')(race);
    else console.log('skip - set PULSE_VICEROY_BIN for local bounded competition');
  } finally { fx.close(); }
}
if (require.main === module) main().catch(e => { console.error(e); process.exitCode = 1; });
module.exports = { main };
