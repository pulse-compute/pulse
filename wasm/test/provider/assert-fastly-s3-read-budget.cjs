'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeFastlyS3, resolveFastlyS3 } = require('../../../packages/provider-fastly/src/toolchain/s3.js');
const { acceptanceToolchain } = require('../s3/acceptance-toolchain.cjs');
const { buildCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan');
const compiler = require('../../packages/compiler/src/canonical-project-compiler');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const extension = require('../../../packages/provider-fastly/src/build/host-extensions');
const contract = require('../../packages/contracts/src/provider/host-extension');
const fixture = require('../support/cache-text-fixture.cjs');
const bounded = require('../fixtures/returning-cache-bounded/create.cjs');

const budget = { verifyMs: 20, finalMs: 60, sendMs: 20, settleMs: 50 };
const result = { ...require('../s3/o1/bindings.json').fastly.bindings.s3.objects, timeoutMs: 200, readBudget: budget };
const normalize = readBudget => normalizeFastlyS3({ result: { ...result, readBudget } });

function config() {
  assert.deepEqual(normalize(budget).result.readBudget, budget);
  assert(Object.isFrozen(normalize(budget).result.readBudget));
  for (const value of [null, undefined, {}, [], { ...budget, extra: 1 }, { ...budget, get sendMs() { assert.fail(); } }])
    assert.throws(() => normalize(value), TypeError);
  for (const key of Object.keys(budget)) for (const value of [0, -1, 1.5, 30001, '1', NaN])
    assert.throws(() => normalize({ ...budget, [key]: value }), TypeError);
  assert.throws(() => normalizeFastlyS3({ result: { ...result, timeoutMs: undefined } }), TypeError);
  for (const kind of ['s3.putText', 's3.head', 's3.list', 's3.getBody', 's3.delete', 's3.putBody'])
    assert.throws(() => resolveFastlyS3([{ kind, resource: { binding: 'result' } }], { result }), /dedicated getText/);
}

function run(fx) {
  const cwd = fx.root, tc = acceptanceToolchain();
  for (const name of ['pulse', 's3', 'crypto']) fs.symlinkSync(path.resolve(__dirname, '../../../packages', name),
    path.join(cwd, 'node_modules/@pulse-compute', name), 'junction');
  const s3 = { result, alias: result };
  const profile = { pulse: { entry: 'app.ts', strict: true, defaultProfile: 'local', crypto: ['SHA-256', 'HMAC-SHA256'] },
    local: { host: 'fastly', target: 'native', fastly: { maxDurationMs: 1000, bindings: { s3 } } } };
  fs.mkdirSync(path.join(cwd, '.pulse'));
  fs.writeFileSync(path.join(cwd, '.pulse/config.ts'), `import {defineConfig} from '@pulse-compute/pulse';
    export default defineConfig(scope => (${JSON.stringify(profile)}));`);
  fs.writeFileSync(path.join(cwd, 'app.ts'), `import {Pulse} from '@pulse-compute/pulse';
    import {s3} from '@pulse-compute/s3';
    import {lookup} from '${fx.name}';
    const app = new Pulse({auto:true});
    app.get('/read', async ctx => {
      const wait = await lookup(ctx, 'public:v1:en:home:highlight:text:small:r1');
      if (wait.status !== 'timeout') return ctx.text('unexpected');
      const first = await s3.getText(ctx, 'result', 'one');
      const second = await s3.getText(ctx, 'alias', 'two');
      return ctx.text(first.status + '/' + second.status);
    }); export default app;`);
  const compiled = tc.compileProject(tc.resolveProject({ cwd }), { target: 'native' });
  const plan = buildCanonicalNativePlan(compiled);
  const options = { maxDurationMs: 1000, realizationArtifacts: compiler.packageRealizationArtifactsForCompiled(compiled) };
  const returningSha256 = contract.returning.grant(extension.policy(extension.select(plan, options), []).contributions);
  options.bindings = { s3, secretStore: 'app_secrets', returningSha256 };
  assert.throws(() => platform.generateFastlyNativePlatformCapabilitiesAssemblyScript(plan,
    { ...options, maxDurationMs: 350 }), /strictly inside/);
  const native = platform.compileFastlyNativePlatformCapabilitiesPlan(plan, options);
  for (const [slack, sendStatus, expected, attempts] of [
    [1n, 0, 'found/failed', 1], [0n, 0, 'failed/failed', 0], [-1n, 0, 'failed/failed', 0],
    [1n, 1, 'failed/failed', 1]
  ]) {
    let now = 0n, sends = 0, signed = false, drops = 0;
    const response = tc.executeFastlyNativePlatformCapabilities(native, {
      request: { path: '/read' }, monotonicClock: () => ({ nanoseconds: now }),
      secrets: { [result.accessKeyIdSecret]: 'test', [result.secretAccessKeySecret]: 'fixture' },
      fixtures: { [result.endpoint + '/' + result.bucket + '/one']: { body: 'Featured', sendStatus } },
      afterHostcall({module, name}) {
        if (module === 'fastly_http_req' && name === 'header_insert' && !signed) {
          signed = true;
          now = 700000000n - slack;
        }
        if (module === 'fastly_http_req' && name === 'send_async') sends++;
      },
      attachReturningHost({ imports, view, writeU32 }) {
        const cache = imports.fastly_cache = {};
        for (const {module, name} of WebAssembly.Module.imports(new WebAssembly.Module(native.wasm)))
          if (module === 'fastly_cache') cache[name] = () => assert.fail(name);
        cache.transaction_lookup_async = (ptr,n,mask,opts,out) => { writeU32(out,910); return 0; };
        cache.close_busy = h => { assert.equal(h,910); drops++; return 0; };
        const select = imports.fastly_async_io.select;
        imports.fastly_async_io.select = (ptr,n,ticks,out) => {
          if (view().getInt32(ptr,true) !== 910) return select(ptr,n,ticks,out);
          now = 600000000n;
          writeU32(out,-1);
          return 0;
        };
      }
    });
    assert.deepEqual([signed,drops,sends,response.response.status,response.response.body], [true,1,attempts,200,expected]);
  }
}
function main() {
  config();
  const fx = fixture(bounded);
  try { run(fx); } finally { fx.close(); }
  console.log('ok - Fastly signed read deadline, exact fit and one attempt across aliases');
}
if (require.main === module) main();
module.exports = main;
