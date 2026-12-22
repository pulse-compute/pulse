'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { compileCanonicalSource } = require('../../packages/compiler/src/canonical-api-compiler');
const { buildCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan');
const { compileFastlyNativePlatformCapabilitiesPlan, assertExecutionImports } =
  require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const { executeFastlyNativePlatformCapabilities } =
  require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');

function main() {
  const source = `export default async function handler(ctx) {
    if (ctx.req.path === '/skip') return ctx.text('skipped')
    const mobile = ctx.fastly.device.isMobile
    return ctx.json({ mobile: mobile ?? null, tablet: ctx.fastly.device.isTablet ?? null,
      bot: ctx.fastly.device.isBot ?? null, again: ctx.fastly.device.isMobile ?? null })
  }`;
  const compile = text => compileCanonicalSource(text, { fileName: 'device.ts', strict: false });
  const plan = buildCanonicalNativePlan(compile(source));
  assert.deepEqual(plan.capabilities.filter(id => id.startsWith('fastly.')), ['fastly.device']);
  assert.equal(plan.effects.length, 0);
  assert.throws(() => buildCanonicalNativePlan(compile(source.replace('ctx.fastly.device.isBot', 'ctx.fastly.device.model'))),
    error => error.diagnostics?.some(row => row.code === 'PULSE_CANONICAL_NATIVE_EXPRESSION_UNSUPPORTED'));
  const pruned = buildCanonicalNativePlan(compile(`export default async function handler(ctx) {
    ctx.log.info(ctx.fastly.device.isBot ? 'bot' : 'other')
    return ctx.text(ctx.fastly.pop || 'unknown')
  }`), { reporting: 'off' });
  assert.ok(!pruned.capabilities.includes('fastly.device') && pruned.capabilities.includes('fastly.execution'));
  const native = compileFastlyNativePlatformCapabilitiesPlan(plan, { cwd: path.resolve(__dirname, '../../..') });
  const imports = native.inspection.imports;
  assert.ok(!imports.some(row => ['wasi_snapshot_preview1', 'fastly_geo', 'fastly_http_downstream'].includes(row.module)));
  for (const name of ['header_value_get', 'lookup']) {
    assert.throws(() => assertExecutionImports(plan, imports.filter(row => row.name !== name)),
      { code: 'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_IMPORT_UNSUPPORTED' });
  }
  assert.throws(() => assertExecutionImports({ capabilities: [] }, imports),
    { code: 'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_IMPORT_UNSUPPORTED' });

  const agent = 'private-test-agent';
  const payload = JSON.stringify({ user_agent: { is_bot: true },
    device: { is_mobile: true, is_tablet: false, is_bot: false, model: 'private-model' } });
  function run(ua, data = payload, options = {}) {
    const headers = [['x-device-mobile', 'true'], ['x-forwarded-user-agent', agent]];
    if (ua !== undefined) headers.push(['User-Agent', ua]);
    const result = executeFastlyNativePlatformCapabilities(native, {
      request: { headers }, devices: new Map([[agent, data]]), ...options
    });
    assert.equal(result.response.status, 200);
    assert.doesNotMatch(JSON.stringify([result.response, result.trace]), /private-test-agent|private-model/);
    return {
      body: result.response.body === 'skipped' ? 'skipped' : JSON.parse(result.response.body),
      calls: result.trace.filter(row => row.module === 'fastly_device_detection' || row.header === 'user-agent').map(row => row.name)
    };
  }
  const flags = (mobile = null, tablet = null, bot = null) => ({ mobile, tablet, bot, again: mobile });
  const calls = ['header_value_get', 'lookup'];
  assert.deepEqual(run(agent, payload, { request: { path: '/skip' } }), { body: 'skipped', calls: [] });
  assert.deepEqual(run(agent), { body: flags(true, false, false), calls });
  for (const ua of [undefined, '', 'x'.repeat(4097)]) {
    assert.deepEqual(run(ua), { body: flags(), calls: ['header_value_get'] });
  }
  assert.deepEqual(run('unknown'), { body: flags(), calls });
  for (const options of [{ deviceStatus: 1 }, { deviceWritten: 4097 }, { deviceWritten: 0 }]) {
    assert.deepEqual(run(agent, payload, options), { body: flags(), calls });
  }
  for (const data of ['', '{', '[]', 'null', 'x'.repeat(4097), payload + 'x', '{"device":null}',
    '{"is_bot":true,"user_agent":{"is_bot":false}}', '{"device":{"is_mobile":1,"is_bot":"false"}}']) {
    assert.deepEqual(run(agent, data), { body: flags(), calls });
  }
  assert.deepEqual(run(agent, '{"device":{"is_tablet":true,"is_mobile":false}}').body, flags(false, true));
  assert.deepEqual(run(agent, '{"device":{"is_mobile":null,"is_bot":true}}').body, flags(null, null, true));
  console.log('ok - Fastly device flags are lazy, bounded, independent and preserve false');
}

if (require.main === module) main();
module.exports = { main };
