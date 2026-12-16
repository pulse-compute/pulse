'use strict';

// Drive real compiled continuations with an injected ABI and nanosecond clock.
// The second operation is an independent witness that application code resumed.
const assert = require('node:assert/strict');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const { assertExactProviderNative } = require('../../../packages/provider-fastly/src/build/canonical-target');
const { executeFastlyNativePlatformCapabilities: execute } = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');
const contract = require('../../packages/contracts/src/provider/host-extension');
const { sensor, wait, definitions, runtime } = require('../support/returning-sensor.cjs');
const ms = 1000000n, duration = 2000n * ms, max = (1n << 63n) - 1n;
const fx = sensor();
let checks = 0;

// Only in the instrumented build. Exercise the real setter and settlement
// checks with the actual ticket and result, without exporting either.
const probes = [{
  point: 'effect.settle', owner: 'test.wait', order: 1,
  body: `  if (effect != 0) return true
  const path = __pulse_fastly_request_path
  if (path == "/stale") return __pulse_invocation_settle(effect, ticket + 1, result) == 1
  if (path == "/foreign") return __pulse_invocation_settle(1, ticket, result) == 1
  if (path == "/forged") return __pulse_invocation_settle(effect, ticket, result + 1) == 1
  if (path == "/setter") return pulse_set_effect_result(effect, result) == 1
  return true`
}, {
  point: 'effect.deliver', owner: 'test.wait', order: 1, before: '  // count accepted deliveries below',
  after: `  if (effect == 0 && accepted == 1) {
    __pulse_fastly_jwt_schema_calls++
    if (__pulse_fastly_request_path == "/duplicate" &&
        __pulse_invocation_settle(effect, __pulse_returning_ticket, result) != 0) unreachable()
  }`
}];

function build({ limits = wait, source = runtime.observe, router = false, instrument = false, twice = false } = {}) {
  const { plan, options } = fx.compile(`
    const value = await observe(ctx, 7);
    ${twice ? 'const second = await observe(ctx, 7);' : ''}
    const witness = await sample(ctx, 8);
    return ctx.text(value.status${twice ? " + '/' + second.status" : ''});`, router, 'observe, sample');
  options.maxDurationMs = Number(duration / ms);
  options.realizationArtifacts = options.realizationArtifacts.map(a => a.data.operation === 'observe'
    ? { ...a, data: contract.returning.binding({ ...definitions.observe, wait: limits }, a.data.entry, source) } : a);
  const selected = adapter.select(plan, options);
  const bindings = { returningSha256: contract.returning.grant(adapter.policy(selected, []).contributions) };
  const native = platform.compileFastlyNativePlatformCapabilitiesPlan(plan,
    { ...options, bindings, lifecycleServices: instrument ? probes : [] });
  assertExactProviderNative(native, bindings);
  assert.throws(() => assertExactProviderNative(native, {}), { code: 'PULSE_HOST_EXTENSION_BINDING' });
  return native;
}

function check(native, o, body, calls, ticks = []) {
  const start = o.start ?? 0n, deadline = start + duration;
  let now = start, live = false, samples = 0, afterAcquire = false, trace;
  const events = [], waits = [];
  const run = () => execute(native, {
    request: { path: o.path || '/page' },
    monotonicClock() {
      if (afterAcquire && ++samples === o.expireSample) now = deadline;
      if (o.clockFailure && events.at(-1) === o.clockFailure) return { status: 1 };
      return { nanoseconds: now };
    },
    afterHostcall({ module, name }) {
      if (module === 'fastly_http_req' && name === 'uri_get') now += o.prior ?? 0n;
      if (module === 'fastly_http_body' && name === 'write' && o.expireWrite) now = deadline;
      if (name === 'send_downstream' && o.expireSend) now = deadline;
    },
    attachReturningHost(host) {
      const { imports, view, writeU32 } = host;
      trace = host.trace;
      if (o.unwrittenClock) {
        const clock = imports.wasi_snapshot_preview1.clock_time_get;
        imports.wasi_snapshot_preview1.clock_time_get = (...args) => events.at(-1) === 'select' ? 0 : clock(...args);
      }
      function consume(handle, name) {
        assert.equal(handle, 910);
        assert(live);
        live = false;
        events.push(name);
        now += o.finish ?? 0n;
      }
      imports.sensor = {
        begin(channel) {
          assert.equal(channel, 7);
          assert(!live);
          events.push('begin');
          now += o.dispatch ?? 0n;
          if (o.beginError) return -1;
          live = true;
          return 910;
        },
        release(handle) { consume(handle, 'release'); return o.closeError ? 1 : 0; },
        acquire(handle) { consume(handle, 'acquire'); afterAcquire = true; return o.acquireError ? -1 : 1; },
        measure(channel) {
          assert.equal(channel, 8);
          assert(!live && now < deadline);
          events.push('resume');
          return 1;
        }
      };
      imports.fastly_async_io.select = (ptr, count, timeout, out) => {
        assert.equal(count, 1);
        assert.equal(view().getInt32(ptr, true), 910);
        assert(live && timeout > 0);
        waits.push(timeout);
        events.push('select');
        now += o.delay ?? 0n;
        if (!o.noWrite) writeU32(out, o.index ?? 0);
        return o.hostError ? 1 : 0;
      };
    }
  });
  if (o.stage) {
    assert.throws(run, e => e.detail?.errorStage === o.stage && e.detail.lastError === 1007);
  } else {
    const { response, instance } = run();
    const x = instance.exports;
    const expired = body === 'Gateway Timeout';
    assert.equal(response.status, expired ? 504 : 200);
    assert.equal(response.body, body);
    assert.equal(x.pulse_fastly_request_expired(), Number(expired));
    assert.equal(x.pulse_fastly_returning_cleanup_failed(), Number(!!o.closeError));
    if (o.accepted !== undefined) assert.equal(x.pulse_fastly_jwt_schema_calls(), o.accepted);
    const pc = x.pulse_program_counter();
    assert.equal(x.pulse_resume(), -2);
    assert.equal(x.pulse_program_counter(), pc);
    assert.equal(x.pulse_set_effect_result(0, 1), 0);
  }
  assert.equal(events.join(' '), calls);
  assert.deepEqual(waits, ticks);
  assert(!live);
  assert.equal(trace.filter(t => t.name === 'send_downstream').length, 1);
  checks++;
}

try {
  const native = build();
  const ready = 'begin select acquire resume', release = 'begin select release resume', hard = 'Gateway Timeout';
  check(native, { prior: 1100n * ms }, 'ready', ready, [150]);
  check(native, { prior: 1650n * ms }, 'ready', ready, [100]);
  check(native, { prior: 1750n * ms }, 'skipped', 'resume');
  check(native, { prior: 1800n * ms }, 'skipped', 'resume');
  check(native, { prior: 1749n * ms }, 'ready', ready, [1]);
  check(native, { prior: 1749n * ms + 1n }, 'skipped', 'resume');
  check(native, { dispatch: 40n * ms + 1n }, 'ready', ready, [109]);
  check(native, { dispatch: 149n * ms + 1n }, 'skipped', 'begin release resume');
  check(native, { dispatch: 150n * ms }, 'timeout', 'begin release resume');
  check(native, { delay: 150n * ms - 1n }, 'ready', ready, [150]);
  check(native, { delay: 150n * ms }, 'timeout', release, [150]);
  check(native, { delay: 151n * ms }, 'timeout', release, [150]);
  check(native, { index: -1, delay: 149n * ms }, 'timeout', release, [150]);
  check(native, { delay: 150n * ms, hostError: true }, 'error', release, [150]);
  check(native, { index: 1 }, 'error', release, [150]);
  check(native, { noWrite: true }, 'error', release, [150]);
  check(native, { index: -1, closeError: true }, 'error', release, [150]);
  check(native, { beginError: true }, 'error', 'begin resume');
  check(native, { acquireError: true }, 'error', ready, [150]);
  check(native, { finish: 300n * ms }, 'ready', ready, [150]);
  check(native, { start: max - duration }, 'ready', ready, [150]);
  check(native, { start: max - duration + 1n }, hard, '');
  check(native, { prior: duration }, hard, '');
  check(native, { dispatch: duration }, hard, 'begin release');
  check(native, { delay: duration }, hard, 'begin select release', [150]);
  check(native, { delay: duration, hostError: true, closeError: true }, hard, 'begin select release', [150]);
  check(native, { clockFailure: 'begin' }, hard, 'begin release');
  check(native, { clockFailure: 'select' }, hard, 'begin select release', [150]);
  check(native, { unwrittenClock: true }, hard, 'begin select release', [150]);
  check(native, { clockFailure: 'release', index: -1 }, hard, 'begin select release', [150]);
  check(native, { prior: ms, delay: -1n }, hard, 'begin select release', [150]);
  check(native, { finish: duration }, hard, 'begin select acquire', [150]);
  check(native, { index: -1, finish: duration }, hard, 'begin select release', [150]);
  check(native, { expireWrite: true }, hard, ready, [150]);
  check(native, { expireSend: true }, 'ready', ready, [150]);

  const observed = build({ instrument: true });
  check(observed, { index: -1, accepted: 1 }, 'timeout', release, [150]);
  // Post-acquisition check, ready slot, resolution, settlement, setter and
  // resume. A ready slot after acceptance cannot revive an expired request.
  for (let expireSample = 1; expireSample <= 6; expireSample++)
    check(observed, { expireSample, accepted: Number(expireSample === 6) }, hard, 'begin select acquire', [150]);
  for (const [path, stage] of [['/stale', 171], ['/foreign', 171], ['/forged', 293], ['/setter', 293], ['/duplicate', 171]])
    check(observed, { path, stage }, '', 'begin select acquire', [150]);

  check(build({ limits: { ...wait, capMs: 0 } }), {}, 'skipped', 'resume');
  check(build({ limits: { ...wait, capMs: 30000, reserveMs: 0 } }), { start: max - duration }, 'ready', ready, [2000]);
  check(build({ router: true, twice: true }), { prior: 1500n * ms, delay: 140n * ms },
    'ready/timeout', 'begin select acquire begin select release resume', [150, 110]);
  const repeat = runtime.observe.replace('const outcome = pulseReturningWait(pending)',
    'const outcome = pulseReturningWait(pending)\n  pulseReturningWait(pending)');
  check(build({ source: repeat }), { index: -1, stage: 294 }, '', 'begin select release', [150]);
  const invalid = runtime.observe.replace('pulseReturningWait(pending)', 'pulseReturningWait(-1)');
  check(build({ source: invalid }), {}, 'error', 'begin release resume');
  console.log('ok - BOUND-02 compiled sensor, injected nanosecond clock and single settlement', checks, native.manifest.wasm.sha256);
} finally { fx.close(); }
