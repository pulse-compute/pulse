'use strict';

// Run directly with an optional clean Pulse checkout for pre-change comparisons.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { compileCanonicalSource } = require('../../packages/compiler/src/canonical-api-compiler');
const { buildCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan');
const contract = require('../../packages/contracts/src/provider/host-extension');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const { instrumentRequestBudget } = require('../../../packages/provider-fastly/src/build/request-budget');
const budget = require('../../../packages/provider-fastly/src/build/request-budget-source');
const { executeFastlyNativePlatformCapabilities: execute } =
  require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');
const { createConditionalKvAuthority } = require('../../../packages/provider-fastly/src/testing/conditional-kv-host');
const checkCache = require('../support/bounded-cache-host.cjs');
const root = path.resolve(__dirname, '../../..');
const platform = 'packages/provider-fastly/src/build/native-platform-capabilities.js';
const current = require(path.join(root, platform));
const hash = data => createHash('sha256').update(data).digest('hex');
const digest = value => hash(JSON.stringify(value));
const probe = '12345678-1234-4abc-8def-123456789abc';
const headers = { 'x-pulse-probe-id': probe };
const maxDurationMs = 2000;

function observe(result, enabled, status, clocks) {
  assert.equal(result.response.status, status);
  assert.equal(result.instance.exports.pulse_fastly_request_expired(), Number(status === 504));
  const calls = name => result.trace.filter(t => t.name === name);
  assert.equal(calls('send_downstream').length, 1);
  const reads = calls('header_value_get').filter(t => t.header === 'x-pulse-probe-id').length;
  assert.equal(reads, Number(enabled));
  const records = Number(enabled && status === 504);
  assert.equal(result.logs.length, records);
  assert.equal(calls('fd_write').length, records);
  let bytes = 0;
  if (records) {
    const message = result.logs[0].message;
    bytes = Buffer.byteLength(message);
    assert.ok(bytes <= 1024 && message.endsWith('\n'));
    const row = JSON.parse(message);
    assert.equal(row.event, 'pulse.request-timeout.v1');
    assert.equal(row.remoteAcceptance, 'unknown');
    assert.equal(row.budgetMs, maxDurationMs);
    assert.equal(row.probeId, probe);
  }
  // Keep the complete trace for off-profile equality. For enabled builds compare
  // operational calls separately from the counted clock, probe and log calls.
  const operations = result.trace.filter(t => t.name !== 'clock_time_get' && t.name !== 'fd_write' &&
    !(t.module === 'pulse_kv_evidence' && t.name === 'clock') &&
    !(t.name === 'header_value_get' && t.header === 'x-pulse-probe-id'));
  return { response: result.response, clocks, reads, records, bytes,
    operations: digest(operations), trace: digest(result.trace) };
}

function writes(native, enabled) {
  return [1999, 2000, 2001].map(delay => {
    const authority = createConditionalKvAuthority();
    authority.stores.set('jobs', new Map());
    const calls = [], waits = [];
    const result = execute(native, {
      clockUnixSeconds: 1700000000, request: { headers },
      conditionalKv: { authority, onCall(stage, detail) {
        if (stage !== 'clock') calls.push(stage);
        if (stage === 'select') waits.push(detail.timeout);
        if (stage === 'insert') return { readyDelayMs: delay };
      } }
    });
    assert.equal(calls.filter(s => s === 'insert').length, 1);
    assert.equal(calls.filter(s => s === 'insert_wait').length, Number(delay < maxDurationMs));
    assert.ok(authority.get('jobs', 'checkpoint'));
    assert.deepEqual(waits, [maxDurationMs]);
    const clocks = result.trace.filter(t => t.name === 'clock_time_get').length;
    return { delay, calls, waits, elapsed: result.monotonicMs,
      ...observe(result, enabled, delay < maxDurationMs ? 200 : 504, clocks) };
  });
}

function waits(native, enabled) {
  const drop = 'start select drop';
  const hit = 'start select acquire state length body read read read read readerClose close';
  return [
    [{ leader: 'hold' }, 503, 'Unavailable', drop],
    [{ leader: 'hold', prior: 1650, ticks: 100 }, 503, 'Unavailable', drop],
    [{ prior: 1800 }, 503, 'Unavailable', ''],
    [{ dispatch: 150 }, 503, 'Unavailable', 'start drop'],
    [{ leader: 'fill', wakeNs: 150000000n }, 503, 'Unavailable', drop],
    [{ leader: 'fill' }, 200, 'Featured', hit],
    [{ leader: 'cancel' }, 200, 'Featured', 'start select acquire state insert write publish close'],
    [{ stall: 'start' }, 504, 'Gateway Timeout', 'start drop'],
    [{ leader: 'hold', stall: 'drop' }, 504, 'Gateway Timeout', drop],
    [{ leader: 'fill', clockError: 'select' }, 504, 'Gateway Timeout', drop],
  ].map(([options, status, text, events]) => {
    let observation;
    const elapsedNs = checkCache(native, { ...options, headers, observe(result, clocks) {
      observation = observe(result, enabled, status, clocks);
    } }, status, text, events);
    assert.ok(observation);
    return { scenario: JSON.stringify(options, (_, v) => typeof v === 'bigint' ? String(v) : v),
      events, elapsedNs: String(elapsedNs), ...observation };
  });
}

function compare(baseline, plan, options, boundedWait) {
  const profiles = [['omitted', current, {}], ['disabled', current, { timeoutDiagnostics: false }],
    ['enabled', current, { timeoutDiagnostics: true }]];
  if (baseline) profiles.unshift(['baseline', baseline, {}]);
  let reference, omitted;
  return profiles.map(([profile, compiler, selection]) => {
    const enabled = profile === 'enabled';
    const native = compiler.compileFastlyNativePlatformCapabilitiesPlan(plan,
      { cwd: root, ...options, maxDurationMs, ...selection });
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(native.wasm));
    assert.equal(imports.some(i => i.name === 'transaction_lookup_async'), boundedWait);
    assert.equal(native.source.includes('const startNs = __request_clock();'), boundedWait);
    assert.equal(/__request_diag_|pulse\.request-timeout\.v1|x-pulse-probe-id/.test(native.source), enabled);
    const manifest = JSON.parse(JSON.stringify(native.manifest));
    assert.equal(manifest.bindings.timeoutDiagnostics, profile === 'baseline' ? undefined : enabled);
    const cases = boundedWait ? waits(native, enabled) : writes(native, enabled);
    if (profile === 'omitted') omitted = manifest;
    if (profile === 'disabled') assert.deepEqual(manifest, omitted);
    if (!reference) reference = { native, imports, manifest, cases };
    if (!enabled) {
      assert.ok(native.source === reference.native.source, 'disabled source drift');
      assert.ok(Buffer.from(native.wasm).equals(reference.native.wasm), 'disabled Wasm drift');
      assert.deepEqual(imports, reference.imports);
      assert.deepEqual(cases, reference.cases);
      if (baseline) {
        const copy = structuredClone(manifest);
        delete copy.bindings.timeoutDiagnostics;
        assert.deepEqual(copy, reference.manifest);
      }
    } else {
      const added = imports.filter(row => !reference.imports.some(i => i.module === row.module && i.name === row.name));
      assert.deepEqual(added.map(i => i.module + '.' + i.name).sort(),
        ['fastly_http_req.header_value_get', 'wasi_snapshot_preview1.fd_write']);
      // Enabling the probe can reorder function indices in optimized Wasm.
      // Verify every existing import by name and kind, including multiplicity.
      const identities = rows => rows.map(i => [i.module, i.name, i.kind]).sort();
      assert.deepEqual(identities(imports.filter(row => !added.includes(row))), identities(reference.imports));
      for (const [index, actual] of cases.entries()) {
        const before = reference.cases[index];
        // Each insert adds one dispatch sample. Each hard timeout adds one snapshot.
        assert.equal(actual.clocks, before.clocks + Number(!boundedWait) + actual.records);
        assert.deepEqual(actual, { ...before, reads: 1, clocks: actual.clocks, records: actual.records,
          bytes: actual.bytes, trace: actual.trace });
      }
    }
    return { profile, boundedWait, wasm: hash(native.wasm), source: hash(native.source),
      bytes: native.wasm.length, manifest: digest(manifest), imports, cases };
  });
}

function main(baselineRoot) {
  const baseline = baselineRoot && require(path.resolve(baselineRoot, platform));
  if (baseline) assert.notEqual(baseline, current);
  for (const bad of [true, false, null, { boundedWait: 1 }, { timeoutDiagnostics: 'true' }, { other: false }]) {
    assert.throws(() => budget.runtimeSource(undefined, false, false, bad), TypeError);
    assert.throws(() => instrumentRequestBudget('', maxDurationMs, {}, undefined, false, bad), TypeError);
  }
  const kv = buildCanonicalNativePlan(compileCanonicalSource(`export default async function handler(ctx) {
  const result = await ctx.kv('jobs').insertIfAbsent('checkpoint',1);
  return ctx.json(result);
}`, { fileName: 'deadline-settlement.ts', strict: false }));
  const groups = compare(baseline, kv, { bindings: { kv: { jobs: 'jobs' } } }, false);
  const fx = require('../support/cache-text-fixture.cjs')(require('../fixtures/returning-cache-bounded/create.cjs'));
  try {
    const file = path.resolve(__dirname, '../fixtures/returning-cache-bounded/required.ts');
    const { plan, options } = fx.compileSource(fs.readFileSync(file, 'utf8'));
    const rows = adapter.policy(adapter.select(plan, options), []).contributions;
    const returningSha256 = contract.returning.grant(rows);
    groups.push(...compare(baseline, plan, { ...options, bindings: {
      returningSha256, backends: { 'https://origin.test': 'origin' }
    } }, true));
  } finally { fx.close(); }
  return groups;
}
module.exports = { main };
if (require.main === module) console.log(JSON.stringify(main(process.argv[2]), null, 2));
