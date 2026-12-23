'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { compileCanonicalSource } = require('../../packages/compiler/src/canonical-api-compiler');
const { buildCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan');
const { assertProviderSupports } = require('../../packages/contracts/src/provider/canonical-provider');
const { compileFastlyNativePlatformCapabilitiesPlan } = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const { executeFastlyNativePlatformCapabilities } = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');

function main() {
  const source = `export default async function handler(ctx) {
    if (ctx.req.path === '/skip') return ctx.text('skipped')
    const pop = ctx.fastly.pop || 'unknown'
    return ctx.json({ pop, region: ctx.fastly.region || 'unknown', trace: ctx.fastly.traceId || 'unknown',
      again: ctx.fastly.pop || 'unknown' })
  }`;
  const compile = text => compileCanonicalSource(text, { fileName: 'metadata.ts', strict: false });
  const logOnly = compile(`export default async function handler(ctx) {
    ctx.log.info('pop=' + (ctx.fastly.pop || 'unknown'))
    return ctx.text('ok')
  }`);
  const pruned = buildCanonicalNativePlan(logOnly, { reporting: 'off' });
  assert.equal(pruned.capabilities.includes('fastly.execution'), false);
  const silent = compileFastlyNativePlatformCapabilitiesPlan(pruned, {
    cwd: path.resolve(__dirname, '../../..'), requirePlatformCapability: false
  });
  assert.doesNotMatch(silent.source, /environ_get|environ_sizes_get/);
  assert.equal(silent.inspection.imports.some(entry => entry.module === 'wasi_snapshot_preview1'), false);
  assert.ok(buildCanonicalNativePlan(logOnly, { reporting: 'info' }).capabilities.includes('fastly.execution'));
  const compiled = compile(source);
  const guarded = compile(source.replaceAll('ctx.fastly.', 'ctx.fastly?.'));
  assert.deepEqual(guarded.metadata.capabilities, compiled.metadata.capabilities);
  const plan = buildCanonicalNativePlan(guarded);
  assert.deepEqual(plan.capabilities, buildCanonicalNativePlan(compiled).capabilities);
  for (const read of ['ctx.fastly?.serviceId', 'ctx.req?.path']) {
    assert.throws(() => buildCanonicalNativePlan(compile(source.replace('ctx.fastly.pop', read))),
      error => error.diagnostics?.some(row => row.code === 'PULSE_CANONICAL_NATIVE_EXPRESSION_UNSUPPORTED'));
  }
  assert.ok(compiled.metadata.capabilities.includes('fastly.execution'));
  const { NODE_PROVIDER_DESCRIPTOR } = require('../../../packages/provider-node/src/runtime/canonical-api-runtime');
  assert.throws(() => assertProviderSupports(compiled.metadata, NODE_PROVIDER_DESCRIPTOR),
    error => error.code === 'PULSE_PROVIDER_CAPABILITY_UNSUPPORTED' && error.detail.missing.includes('fastly.execution'));
  assert.throws(() => buildCanonicalNativePlan(compile(source.replace('ctx.fastly.pop', 'ctx.fastly.serviceId'))),
    error => error.diagnostics?.some(row => row.code === 'PULSE_CANONICAL_NATIVE_EXPRESSION_UNSUPPORTED' && row.message.includes('ctx.fastly.serviceId')));
  assert.equal(plan.effects.length, 0);
  const native = compileFastlyNativePlatformCapabilitiesPlan(plan, { cwd: path.resolve(__dirname, '../../..') });
  const { assertExactProviderNative } = require('../../../packages/provider-fastly/src/build/canonical-target');
  assert.throws(() => assertExactProviderNative(native, {}, { capabilities: [] }),
    { code: 'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_IMPORT_UNSUPPORTED' });
  const imports = native.inspection.imports.filter(item => item.module === 'wasi_snapshot_preview1');
  assert.deepEqual(imports.map(item => item.name).sort(), ['environ_get', 'environ_sizes_get']);
  const environment = { FASTLY_POP: 'IAD', FASTLY_REGION: 'US-East', FASTLY_TRACE_ID: 'abc123',
    FASTLY_POP_OTHER: 'ignored', OTHER: 'never-publish' };
  function observe(options = {}) {
    const result = executeFastlyNativePlatformCapabilities(native, {
      environment, request: { headers: [['fastly-pop', 'spoofed'], ['fastly-trace-id', 'spoofed']] }, ...options
    });
    assert.equal(result.response.status, 200);
    assert.doesNotMatch(JSON.stringify([result.response, result.trace]), /never-publish/);
    return { body: result.response.body, calls: result.trace.filter(row => row.name?.startsWith('environ_')).map(row => row.name) };
  }
  const full = observe();
  assert.deepEqual(JSON.parse(full.body), { pop: 'IAD', region: 'US-East', trace: 'abc123', again: 'IAD' });
  assert.deepEqual(full.calls, ['environ_sizes_get', 'environ_get']);
  assert.deepEqual(observe({ request: { path: '/skip' } }), { body: 'skipped', calls: [] });
  const unknown = { pop: 'unknown', region: 'unknown', trace: 'unknown', again: 'unknown' };
  for (const options of [{ environment: {} }, { environmentSizeStatus: 1 }, { environmentReadStatus: 1 },
    { environment: { FASTLY_POP: 'x'.repeat(65), FASTLY_REGION: 'bad\nvalue', FASTLY_TRACE_ID: '' } }]) {
    assert.deepEqual(JSON.parse(observe(options).body), unknown);
  }
  const tooLarge = observe({ environment: { FASTLY_POP: 'IAD', EXTRA: 'x'.repeat(8192) } });
  assert.deepEqual(tooLarge.calls, ['environ_sizes_get']);
  assert.deepEqual(JSON.parse(tooLarge.body), unknown);
  assert.deepEqual(JSON.parse(observe({ environment: { FASTLY_REGION: 'Europe' } }).body), { ...unknown, region: 'Europe' });
  console.log('ok - Fastly Native execution metadata is bounded, optional and lazy');
}

module.exports = { main };
if (require.main === module) main();
