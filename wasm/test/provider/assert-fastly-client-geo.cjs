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
    const country = ctx.fastly.geo.countryCode || 'unknown'
    return ctx.json({ country, region: ctx.fastly.geo.region || 'unknown', again: ctx.fastly.geo.countryCode || 'unknown' })
  }`;
  const compile = text => compileCanonicalSource(text, { fileName: 'geo.ts', strict: false });
  const plan = buildCanonicalNativePlan(compile(source));
  assert.ok(plan.capabilities.includes('fastly.geo'));
  assert.ok(!plan.capabilities.includes('fastly.execution'));
  assert.equal(plan.effects.length, 0);
  assert.throws(() => buildCanonicalNativePlan(compile(source.replace('ctx.fastly.geo.region', 'ctx.fastly.geo.city'))),
    error => error.diagnostics?.some(row => row.code === 'PULSE_CANONICAL_NATIVE_EXPRESSION_UNSUPPORTED'));
  const pruned = buildCanonicalNativePlan(compile(`export default async function handler(ctx) {
    ctx.log.info('country=' + (ctx.fastly.geo.countryCode || 'unknown'))
    return ctx.text(ctx.fastly.pop || 'unknown')
  }`), { reporting: 'off' });
  assert.ok(!pruned.capabilities.includes('fastly.geo') && pruned.capabilities.includes('fastly.execution'));
  const native = compileFastlyNativePlatformCapabilitiesPlan(plan, { cwd: path.resolve(__dirname, '../../..') });
  const imports = native.inspection.imports;
  assert.ok(!imports.some(item => item.module === 'wasi_snapshot_preview1'));
  for (const name of ['downstream_client_ip_addr', 'lookup']) {
    assert.throws(() => assertExecutionImports(plan, imports.filter(row => row.name !== name)),
      { code: 'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_IMPORT_UNSUPPORTED' });
  }
  assert.throws(() => assertExecutionImports({ capabilities: [] }, imports),
    { code: 'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_IMPORT_UNSUPPORTED' });

  const clientAddress = [192, 0, 2, 18];
  const geoPayload = JSON.stringify({ city: 'private-city', country_code3: 'USA', country_code: 'US', region: 'CO',
    latitude: 39.5, as_number: 123, proxy_type: null });
  function run(options = {}) {
    const result = executeFastlyNativePlatformCapabilities(native, {
      request: { headers: [['x-forwarded-for', '203.0.113.44'], ['fastly-client-ip', '203.0.113.44'], ['country-code', 'NZ']] },
      clientAddress, geoPayload, ...options
    });
    assert.equal(result.response.status, 200);
    assert.doesNotMatch(JSON.stringify([result.response, result.trace]), /private-city|192\.0\.2\.18/);
    return {
      body: result.response.body,
      calls: result.trace.filter(row => ['fastly_http_downstream', 'fastly_geo'].includes(row.module)).map(row => row.name)
    };
  }
  assert.deepEqual(run({ request: { path: '/skip' } }), { body: 'skipped', calls: [] });
  const expected = (country = 'unknown', region = 'unknown') => ({ country, region, again: country });
  for (const address of [clientAddress, [32, 1, 13, 184, ...Array(12).fill(0)]]) {
    const full = run({ clientAddress: address });
    assert.deepEqual(JSON.parse(full.body), expected('US', 'CO'));
    assert.deepEqual(full.calls, ['downstream_client_ip_addr', 'lookup']);
  }
  for (const options of [{ clientAddressStatus: 1 }, { clientAddress: [] }, { clientAddress: [1, 2, 3] }, { clientAddress: Array(17).fill(0) }]) {
    const unavailable = run(options);
    assert.deepEqual(unavailable.calls, ['downstream_client_ip_addr']);
    assert.deepEqual(JSON.parse(unavailable.body), expected());
  }
  for (const options of [{ geoStatus: 1 }, { geoWritten: 4097 }, { geoWritten: 0 },
    ...['', 'null', '[]', '{}', '{"country_code":"US"', '{"region":"CO"}x', 'x'.repeat(4097),
      '{"country_code":"USA","region":"West"}', '{"country_code":7,"region":false}'].map(geoPayload => ({ geoPayload }))]) {
    const unavailable = run(options);
    assert.deepEqual(unavailable.calls, ['downstream_client_ip_addr', 'lookup']);
    assert.deepEqual(JSON.parse(unavailable.body), expected());
  }
  assert.deepEqual(JSON.parse(run({ geoPayload: '{"country_code":"AX","region":null}' }).body), expected('AX'));
  assert.deepEqual(JSON.parse(run({ geoPayload: '{"region":"01","country_code":"JP"}' }).body), expected('JP', '01'));
  console.log('ok - Fastly client geo uses one bounded, lazy peer lookup, independently of execution metadata');
}

if (require.main === module) main();
module.exports = { main };
