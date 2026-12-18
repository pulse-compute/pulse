'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { assertExactProviderNative } = require('../../../packages/provider-fastly/src/build/canonical-target');
const contract = require('../../packages/contracts/src/provider/host-extension');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const { executeFastlyNativePlatformCapabilities: execute } = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');
const createFixture = require('../support/cache-text-fixture.cjs');
const observed = require('../fixtures/returning-cache-bounded/observed.cjs');
const { counters, waitCounters } = require('../qualification/cache/operators/counters.cjs');
const { origin } = require('../qualification/cache/routes.cjs');
const dir = path.resolve(__dirname, '../qualification/cache/operators');
const key = 'px:canary-tenant:item:audience:html:r1:v1:utf8';
const payload = 'edition·' + key + '·✓';
const access = 'canary-credential';
const poison = 'https://private.test/secret?key=canary';
const pending = 735198, handle = 825967;
const secrets = [key, payload, access, poison, origin, String(pending), String(handle), 'pulse:ct1:', '<>', 'canary'];
const pin = '43dc00a5f706cae8cf61d0e438517d7130beb1541fb6979695ca449bf4181ecd';
const message = name => '[pulse:info] cache.wait.v1 ' + name + '\n';

function compile(fx, file, prepared = false) {
  const { plan, options } = fx.compileSource(fs.readFileSync(path.join(dir, file), 'utf8'), { reporting: 'info' });
  const selected = adapter.select(plan, options);
  const program = ts.createProgram([path.join(fx.root, 'app.ts')], {
    strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: { '@pulse-compute/runtime': [path.resolve(__dirname, '../../../packages/runtime/src/index.d.ts')] }
  });
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => d.messageText), []);
  const bindings = { backends: { [origin]: 'origin' } };
  if (prepared) assert.equal(selected.length, 0);
  else {
    assert.equal(contract.returning.grant(adapter.policy(selected, []).contributions), pin);
    Object.assign(bindings, { returningSha256: pin, logEndpoint: 'cache-ops' });
  }
  const native = platform.compileFastlyNativePlatformCapabilitiesPlan(plan, {
    ...options, bindings, maxDurationMs: 2000, requirePlatformCapability: !prepared
  });
  assertExactProviderNative(native, bindings);
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(native.wasm));
  assert.equal(imports.some(i => i.module === 'fastly_cache'), !prepared);
  assert.equal(imports.some(i => i.module === 'fastly_log'), !prepared);
  console.log('ok - operator build', file, native.manifest.wasm.sha256);
  return native;
}

function check(native, o, status, order, events, loss = {}) {
  const { mode = 'enabled', action = 'required', hit } = o;
  const policy = (status, winner, mode, action) => ({ status, headers: {
    'x-winner': winner, 'x-wait-policy': action, ...(mode ? { 'x-cache-mode': mode } : {})
  } });
  const calls = [], raw = [], lines = [];
  const cached = Buffer.from(hit ?? '');
  let body, busy = false, active = false;
  const result = execute(native, {
    request: { path: '/page', headers: { 'x-access': access, 'x-winner': poison,
      'x-cache-mode': 'enabled', 'x-wait-policy': 'fallback' } },
    fixtures: {
      [origin+'/current']: { ...policy(o.current ?? 200, key, mode, action), delayMs: o.prior ?? 0 },
      [origin+'/verify']: policy(o.verify ?? 200, o.winner ?? key, o.recheck ?? mode, o.nextAction ?? action),
      [origin+'/value']: { status: o.status ?? 200, body: o.bytes ?? payload },
      [origin+'/fallback']: { status: o.status ?? 200, body: o.bytes ?? payload }
    },
    ...loss,
    onLogWrite(line) { lines.push(line); },
    onOutboundRequest({ url, headers }) {
      const stage = url.slice(origin.length + 1);
      calls.push(stage);
      assert.equal(headers.some(([k, v]) => k === 'x-access' && v === access), ['current', 'verify'].includes(stage));
    },
    hostcallDelayMs: { 'fastly_cache.get_state': o.slow ?? 0 },
    attachReturningHost({ imports, view, readUtf8, writeU32, alloc, bodies, bodyBytes }) {
      const log = imports.fastly_log.write;
      imports.fastly_log.write = (id, ptr, length, out) => {
        raw.push(readUtf8(ptr, length)); // Before any host trimming or redaction.
        return log(id, ptr, length, out);
      };
      const select = imports.fastly_async_io.select;
      imports.fastly_async_io.select = (ptr, count, ticks, out) => {
        if (view().getUint32(ptr, true) !== pending) return select(ptr, count, ticks, out);
        assert(busy && count === 1 && ticks === 150);
        calls.push('select');
        writeU32(out, o.timeout ? -1 : 0);
        return o.fail ? 1 : 0;
      };
      function open(h, out) {
        assert(active && h === handle && body === undefined);
        body = alloc('body');
        bodies.set(body, { bytes: cached, writes: [], readOffset: 0, fixture: {} });
        writeU32(out, body);
        return 0;
      }
      imports.fastly_cache = {
        transaction_lookup_async(ptr, n, mask, opts, out) {
          assert(readUtf8(ptr, n) === 'pulse:ct1:' + key);
          calls.push('start');
          if (o.startError) return 1;
          busy = true;
          writeU32(out, pending);
          return 0;
        },
        cache_busy_handle_wait(h, out) {
          assert(busy && h === pending);
          calls.push('acquire');
          busy = false;
          active = !o.acquireError;
          writeU32(out, handle);
          return active ? 0 : 1;
        },
        close_busy(h) { assert(busy && h === pending); busy = false; calls.push('drop'); return o.closeError ? 1 : 0; },
        get_state(h, out) { assert(active && h === handle); writeU32(out, hit === undefined ? 8 : 3); return 0; },
        get_length(h, out) { view().setBigUint64(out, BigInt(cached.length), true); return 0; },
        get_body(h, mask, opts, out) { calls.push('read'); return open(h, out); },
        transaction_insert(h, mask, opts, out) { calls.push('insert'); return open(h, out); },
        transaction_cancel(h) { assert(active && h === handle); calls.push('cancel'); return o.cancelError ? 1 : 0; },
        close(h) { assert(active && h === handle); active = false; calls.push('close'); return o.closeError ? 1 : 0; }
      };
      const close = imports.fastly_http_body.close;
      imports.fastly_http_body.close = h => {
        if (body === h) {
          if (hit === undefined) assert(bodyBytes(h).equals(Buffer.from(payload)));
          body = undefined;
        }
        return close(h);
      };
    }
  });
  assert.equal(calls.join(' '), order);
  assert(!active && !busy && body === undefined);
  assert.equal(result.response.status, status);
  assert.equal(result.trace.filter(x => x.name === 'send_downstream').length, 1);
  assert.equal(result.instance.exports.pulse_fastly_returning_cleanup_failed?.() ?? 0, Number(!!(o.closeError || o.cancelError)));
  if (status === 200) {
    assert(result.response.body === (events.includes('omitted') ? 'omitted' : payload));
    assert(result.response.headers.some(([k,v]) => k === 'cache-control' && v === 'private, no-store'));
  }
  const expected = events.map(message);
  const diagnostics = JSON.stringify({ raw, lines, logs: result.logs,
    stream: result.trace.filter(entry => entry.module === 'fastly_log') });
  for (const secret of secrets) assert(!diagnostics.includes(secret));
  assert.deepEqual(raw, loss.logEndpointFailure ? [] : expected);
  const accepted = loss.logWriteFailure ? [] : raw.map(s => s.slice(0, loss.logWriteMaxBytes));
  assert.deepEqual(lines, accepted);
  assert.deepEqual(result.logs.map(l => l.message), accepted);
  assert(result.logs.every(l => l.endpoint === 'cache-ops'));
  const collected = waitCounters();
  for (const line of lines) assert.equal(collected.observe(line), loss.logWriteMaxBytes === undefined);
  const snapshot = collected.snapshot();
  for (const [label, count] of Object.entries(snapshot))
    assert.equal(count, accepted.filter(line => line === message(label)).length);
  for (const secret of secrets) assert(!JSON.stringify(snapshot).includes(secret));
  return [result.response.status, result.response.headers, result.response.body];
}

async function main() {
  const fx = createFixture(observed);
  try {
    const native = compile(fx, 'bounded.ts');
    const prepared = compile(fx, 'prepared.ts', true);
    const hit = 'current start select acquire read close verify';
    const miss = 'current start select acquire value verify';
    const drop = 'current start select drop';
    const direct = 'current value verify';
    const optional = { timeout: true, action: 'optional' };
    const fallback = { timeout: true, action: 'fallback' };
    const cases = [
      [{ hit: payload }, 200, hit, ['ready']],
      [{ hit: payload, slow: 300 }, 200, hit, ['ready']],
      [{ hit: payload, slow: 2000 }, 504, 'current start select acquire close', []],
      [{}, 200, miss + ' insert close', ['ready']],
      [optional, 200, drop, ['timeout', 'omitted']],
      [{ timeout: true }, 503, drop, ['timeout', 'unavailable']],
      [{ timeout: true, action: 'unknown' }, 503, drop, ['timeout', 'unavailable']],
      [{ prior: 1800 }, 503, 'current', ['skipped', 'unavailable']],
      [{ ...optional, prior: 1800 }, 200, 'current', ['skipped', 'omitted']],
      [fallback, 200, drop + ' fallback verify', ['timeout', 'fallback']],
      [{ ...fallback, status: 503 }, 503, drop + ' fallback', ['timeout', 'unavailable']],
      [{ ...fallback, verify: 403 }, 403, drop + ' fallback verify', ['timeout']],
      [{ ...fallback, winner: poison }, 409, drop + ' fallback verify', ['timeout']],
      [{ ...fallback, nextAction: 'required' }, 409, drop + ' fallback verify', ['timeout']],
      [{ ...fallback, recheck: 'off' }, 409, drop + ' fallback verify', ['timeout']],
      [{ ...fallback, prior: 1800 }, 200, 'current fallback verify', ['skipped', 'fallback']],
      [{ ...fallback, bytes: poison }, 502, drop + ' fallback', ['timeout']],
      [{ ...optional, closeError: true }, 503, drop, ['timeout', 'cleanup-failed', 'unavailable']],
      [{ startError: true, action: 'fallback' }, 503, 'current start', ['failed', 'unavailable']],
      [{ fail: true }, 503, drop, ['failed', 'unavailable']],
      [{ fail: true, closeError: true }, 503, drop, ['failed', 'cleanup-failed', 'unavailable']],
      [{ acquireError: true }, 503, 'current start select acquire', ['ready', 'unavailable']],
      [{ hit: payload, closeError: true }, 503, 'current start select acquire read close', ['ready', 'cleanup-failed', 'unavailable']],
      [{ closeError: true }, 503, miss + ' insert close', ['ready', 'cleanup-failed', 'unavailable']],
      [{ verify: 403, cancelError: true }, 403, miss + ' cancel close', ['ready', 'cleanup-failed']],
      [{ hit: payload, recheck: 'off' }, 409, hit, ['ready']],
      [{ hit: poison }, 502, 'current start select acquire read close', ['ready']],
      [{ current: 403 }, 403, 'current', []],
      ...['off', '', 'unknown'].map(mode => [{ mode }, 200, direct, ['bypass']]),
      [{ mode: 'off', verify: 403 }, 403, direct, ['bypass']],
      [{ mode: 'off', bytes: poison }, 502, 'current value', ['bypass']]
    ];
    for (const row of cases) {
      const control = check(native, ...row);
      for (const loss of [{ logEndpointFailure: true }, { logWriteFailure: true }, { logWriteMaxBytes: 10 }, { logWriteMaxBytes: 0 }])
        assert.deepEqual(check(native, ...row, loss), control);
    }
    for (const [o, code, calls] of [[{}, 200, direct], [{current:403}, 403, 'current'],
      [{verify:403}, 403, direct], [{winner:poison}, 409, direct], [{bytes:poison}, 502, 'current value']])
      check(prepared, o, code, calls, []);
    const counts = waitCounters();
    const empty = counts.snapshot();
    assert.deepEqual(empty, { ready: 0, timeout: 0, skipped: 0, failed: 0, 'cleanup-failed': 0,
      omitted: 0, unavailable: 0, fallback: 0, bypass: 0 });
    for (const bad of [null, {}, 'x'.repeat(4096), '[pulse:info] cache.v1 wait\n', message('unknown'),
      message('ready') + access, message('timeout').trim(), message('failed') + message('skipped')])
      assert.equal(counts.observe(bad), false);
    assert.deepEqual(counts.snapshot(), empty);
    assert(counts.observe(message('ready')));
    assert(counts.observe(message('ready')));
    assert.deepEqual(counts.snapshot(), { ...empty, ready: 2 });
    assert.equal(counters().observe(message('ready')), false);
    console.log('ok - BOUND-04A', cases.length, 'operator cases with four telemetry faults each and prepared rollback');
    if (process.env.PULSE_VICEROY_BIN) await require('../qualification/cache/operators/bounded-local.cjs')(fx.root, native, prepared);
    else console.log('skip - set PULSE_VICEROY_BIN for local operator replay');
  } finally { fx.close(); }
}
if (require.main === module) main();
module.exports = { main };
