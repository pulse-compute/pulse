'use strict';
const assert = require('node:assert/strict');
const { executeFastlyNativePlatformCapabilities: execute } =
  require('./node_modules/@pulse-compute/provider-fastly/src/testing/native-platform-capabilities-host');
const { budgets, variants, origin, keyFor, content, access } = require('./cases.cjs');
const { schedules, requests, outcome, measure, reconcile, summarize } = require('./matrix.cjs');

function sensor(wasm) {
  for (const timeout of [true,false]) {
    const calls = [];
    let elapsed = 0;
    const r = execute(wasm, {
      monotonicClock: () => ({ nanoseconds: BigInt(elapsed) * 1000000n }),
      attachReturningHost({ imports, writeU32, view }) {
        imports.sensor = {
          begin(n) { assert.equal(n,7); calls.push('begin'); return 731; },
          acquire(h) { assert.equal(h,731); calls.push('acquire'); return 1; },
          release(h) { assert.equal(h,731); calls.push('release'); return 0; }
        };
        imports.fastly_async_io.select = (ptr,n,ticks,out) => {
          assert(n === 1 && view().getInt32(ptr,true) === 731 && ticks === 150);
          calls.push('select');
          elapsed += timeout ? ticks : 40;
          writeU32(out, timeout ? -1 : 0);
          return 0;
        };
      }
    });
    assert.deepEqual(calls, ['begin','select',timeout ? 'release' : 'acquire']);
    assert.equal(r.response.body, timeout ? 'timeout' : 'ready');
    assert.equal(r.trace.filter(x => x.name === 'send_downstream').length, 1);
  }
  return { ready: true, timeout: true };
}

// One virtual timeline per request. The owner runs first and establishes
// publication at delay. Followers replay from that owner's content start.
// Only Viceroy exercises real concurrent clients.
function trial(wasm, kind, budget, t) {
  const key = keyFor(t.id), text = content(key);
  const bounded = kind === 'bounded';
  let published = false;
  const samples = requests(t).map(req => {
    const { role, policy } = req;
    const follower = role === 'follower', hit = published;
    const winner = { headers: { 'x-winner': key, 'x-wait-policy': policy,
      'x-cache-mode': t.scenario === 'bypass' ? 'off' : 'enabled' } };
    const revoked = t.scenario === 'cancel' && role === 'owner';
    const expected = outcome(t, req, kind, budget);
    const calls = [], times = {};
    const row = { ...req, current: 0, reads: 0, verify: 0 };
    let pending = false, acquired = false, body, writer = false, owns = false;
    let offset = 0, base = 0;
    const now = () => base + offset;
    const advance = ms => { offset += ms; };
    const r = execute(wasm, {
      monotonicClock(ms) { base = ms; return { nanoseconds: BigInt(now()) * 1000000n }; },
      request: { path: '/page', headers: { 'x-access': access } },
      fixtures: {
        [origin + '/current']: { ...winner, status: t.scenario === 'denied' ? 403 : 200, delayMs: follower ? t.prior : 0 },
        [origin + '/verify']: { ...winner, status: revoked ? 403 : 200 },
        [origin + '/value']: { body: text, delayMs: t.delay }
      },
      onOutboundRequest({ url, headers }) {
        const stage = url.slice(origin.length + 1);
        assert(['current','value','verify'].includes(stage));
        assert.equal(headers.some(([name,v]) => name === 'x-access' && v === access), stage !== 'value');
        row[stage === 'value' ? 'reads' : stage]++;
      },
      attachReturningHost({ imports, view, writeU32, alloc, bodies, bodyBytes, readUtf8 }) {
        const event = name => { assert(!calls.includes(name)); calls.push(name); times[name] = now(); };
        function check(h) { assert(acquired && h === 910); }
        function acquire(out) { acquired = true; writeU32(out,910); event('acquire'); return 0; }
        function consume(h) { assert(pending && h === 911); pending = false; }
        function open(out) {
          assert.equal(body, undefined);
          body = alloc('body');
          bodies.set(body, { bytes: Buffer.from(writer ? '' : text), writes: [], readOffset: 0, fixture: {} });
          writeU32(out,body);
          return 0;
        }
        const select = imports.fastly_async_io.select;
        imports.fastly_async_io.select = (ptr,n,ticks,out) => {
          if (view().getInt32(ptr,true) !== 911) return select(ptr,n,ticks,out);
          assert(pending && n === 1);
          event('select');
          const allowance = Math.min(150, budget - now() - 250);
          assert(ticks > 0 && ticks === allowance);
          times.allowance = ticks;
          const delay = follower ? t.delay : 0;
          advance(Math.min(ticks, delay));
          writeU32(out, delay >= ticks ? -1 : 0);
          times.wake = now();
          return 0;
        };
        imports.fastly_cache = {
          [bounded ? 'transaction_lookup_async' : 'transaction_lookup'](ptr,n,mask,opts,out) {
            assert(readUtf8(ptr,n) === 'pulse:ct1:' + key);
            event('start');
            if (bounded) { pending = true; writeU32(out,911); return 0; }
            if (follower) advance(t.delay);
            return acquire(out);
          },
          close_busy(h) { consume(h); event('drop'); return 0; },
          cache_busy_handle_wait(h,out) { consume(h); return acquire(out); },
          get_state(h,out) { check(h); owns = !hit; writeU32(out, hit ? 3 : 8); return 0; },
          get_length(h,out) { check(h); view().setBigUint64(out, BigInt(Buffer.byteLength(text)), true); return 0; },
          get_body(h,mask,opts,out) { check(h); assert(hit); event('reader'); return open(out); },
          transaction_cancel(h) { check(h); assert(owns); owns = false; event('cancel'); return 0; },
          transaction_insert(h,mask,opts,out) {
            check(h); assert(owns && !published); owns = false; writer = true; event('writer'); return open(out);
          },
          close(h) { check(h); assert(!owns && body === undefined); acquired = false; event('close'); return 0; }
        };
        const close = imports.fastly_http_body.close;
        imports.fastly_http_body.close = h => {
          if (h === body) {
            if (writer) { assert(bodyBytes(h).equals(Buffer.from(text))); published = true; }
            event('body-close');
            body = undefined;
          }
          return close(h);
        };
      }
    });
    assert(!pending && !acquired && body === undefined && !owns);
    assert.equal(r.instance.exports.pulse_fastly_returning_cleanup_failed(), 0);
    assert.equal(r.trace.filter(x => x.name === 'send_downstream').length, 1);
    let order = bounded ? 'start select acquire ' : 'start acquire ';
    if (expected === 'hit') order += 'reader body-close close';
    else if (expected === 'filled') order += 'writer body-close close';
    else if (revoked) order += 'cancel close';
    else if (expected === 'expired') order += 'close';
    else order = expected.startsWith('timeout') ? 'start select drop' : '';
    assert.equal(calls.join(' '), order);
    const measured = measure(r.response, key, expected, r.monotonicMs + offset, budget);
    if (follower && bounded) assert(measured.ms < budget);
    return { ...row, ...measured, times, calls, sends: 1, cleanupFailed: false };
  });
  reconcile(t,samples);
  return { kind, budget, ...t, samples };
}

module.exports = function injected(read) {
  const trials = [];
  for (const budget of budgets) for (const kind of variants) {
    const wasm = read(kind + '-' + budget + '.wasm');
    for (const t of schedules(budget)) trials.push(trial(wasm,kind,budget,t));
  }
  return { trials, summary: summarize(trials), sensor: sensor(read('sensor.wasm')) };
};
