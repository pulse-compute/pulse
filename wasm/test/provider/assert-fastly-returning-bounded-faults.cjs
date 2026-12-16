'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const check = require('../support/bounded-cache-host.cjs');
const { launch } = require('../qualification/cache/hosted/local.cjs');

// Only this test build counts accepted deliveries, replays a live result
// or traps with a held claim. The handler has no access to these hooks.
function build(fx, compile) {
  const input = fx.compile(`
    const key = 'public:v1:en:home:highlight:text:small:r1';
    const found = await lookup(ctx, key);
    if (found.status === 'hit') return ctx.text(found.text);
    if (found.status === 'error') return ctx.text(found.code + '/' + found.outcome);
    if (found.status !== 'miss') return ctx.text(found.status);
    if (ctx.req.path === '/early') return ctx.text('early');
    if (ctx.req.path === '/cancel') {
      const stopped = await cancel(ctx, key, found.claim);
      if (stopped.status === 'error') return ctx.text(stopped.code + '/' + stopped.outcome);
      return ctx.text(stopped.status);
    }
    const saved = await fill(ctx, key, found.claim, 'Featured', 30);
    if (saved.status === 'error') return ctx.text(saved.code + '/' + saved.outcome);
    return ctx.text(saved.status);`);
  const site = input.plan.effects.findIndex(e => e.operation === 'lookup');
  assert(site >= 0);
  return compile(input, 2000, [{
    point: 'effect.deliver', owner: 'test.bounded', order: 1,
    before: '  // observe acceptance before the driver clears the ticket',
    after: `  if (accepted == 1) {
      // Reuse the lifecycle test harness's otherwise unused exported counter.
      __pulse_fastly_jwt_schema_calls++
      if (effect == ${site}) {
        if (__pulse_fastly_request_path == "/trap" && __pulse_returning_reference.length > 0) unreachable()
        if (__pulse_fastly_request_path == "/replay") {
          if (__pulse_fastly_jwt_schema_calls != 1 || __pulse_returning_ticket <= 0 ||
              __pulse_invocation_settle(effect, __pulse_returning_ticket, result) != 0 ||
              __pulse_fastly_error_stage != 171) unreachable()
        }
      }
    }`
  }]);
}

const selected = 'start select';
const dropped = selected + ' drop';
const acquired = selected + ' acquire';
const known = acquired + ' state';
const cancelled = known + ' cancel close';
const opened = known + ' length body';
const read = opened + ' read';
const hit = read + ' read read read readerClose close';
const inserted = known + ' insert';
const written = inserted + ' write';
const filled = written + ' publish close';
const abandoned = written + ' abandon close';
const cutoff = 150000000n;
const late = { expired: true, deliveries: 0 };
const cleanup = { cleanup: true };
const follower = { leader: 'fill' };

// Expected traces are independent of host state. No observation after the
// hard fence can deliver a result, even if the host returned success.
const cases = [
  ['ready one ns before', hit, 'Featured', { ...follower, wakeNs: cutoff - 1n }],
  ['ready exactly at cutoff', dropped, 'timeout', { ...follower, wakeNs: cutoff }],
  ['ready one ns after', dropped, 'timeout', { ...follower, wakeNs: cutoff + 1n }],
  ['owner transition at cutoff', dropped, 'timeout', { leader: 'cancel', wakeNs: cutoff }],
  ['short select', dropped, 'timeout', { prior: 1650, ticks: 100, leader: 'hold' }],
  ['dispatch leaves sub-tick', 'start drop', 'skipped', { dispatchNs: cutoff - 1n }],
  ['failed start', 'start', 'lookup/not-written', { fail: ['start'] }],
  ['invalid pending', 'start', 'lookup/not-written', { invalid: 'start' }],
  ['missing pending', 'start', 'lookup/not-written', { unwritten: 'start' }],
  ['failed select', dropped, 'lookup/not-written', { fail: ['select'] }],
  ['invalid index', dropped, 'lookup/not-written', { index: 1 }],
  ['unwritten index', dropped, 'lookup/not-written', { unwritten: 'select' }],
  ['failed select at cutoff plus failed drop', dropped, 'lookup/not-written',
    { wakeNs: cutoff, fail: ['select', 'drop'], ...cleanup }],
  ['failed timeout drop', dropped, 'close/not-written', { leader: 'hold', fail: ['drop'], ...cleanup }],
  ['failed sub-tick drop', 'start drop', 'close/not-written', { dispatchNs: cutoff - 1n, fail: ['drop'], ...cleanup }],
  ['failed acquire', acquired, 'lookup/not-written', { fail: ['acquire'] }],
  ['invalid transaction', acquired, 'lookup/not-written', { invalid: 'acquire' }],
  ['missing transaction', acquired, 'lookup/not-written', { unwritten: 'acquire' }],
  ['state plus close', known + ' close', 'state/unknown', { fail: ['state', 'close'], ...cleanup }],
  ['cancelled leader grants ownership', filled, 'filled', { leader: 'cancel', deliveries: 2 }],
  ['explicit cancellation', cancelled, 'cancelled', { path: '/cancel', deliveries: 2 }],
  ['cancel plus close', cancelled, 'cancel/unknown', { path: '/cancel', fail: ['cancel', 'close'], deliveries: 2, ...cleanup }],
  ['early return cleanup', cancelled, 'early', { path: '/early', fail: ['cancel', 'close'], ...cleanup }],
  ['replayed timeout', dropped, null, { path: '/replay', leader: 'hold' }],
  ['replayed owner', cancelled, null, { path: '/replay' }],
  ['readiness clock fails', dropped, null, { ...late, clockError: 'select' }],
  ['regression', dropped, null, { ...late, prior: 1, wakeNs: -1n }],
  ['dispatch expiry', 'start drop', null, { ...late, stall: 'start' }],
  ['simultaneous expiry and failed drop', dropped, null, { ...late, wakeNs: 2000000000n, fail: ['drop'], ...cleanup }],
  ['expiry during release', dropped, null, { ...late, leader: 'hold', stall: 'drop' }],
  ['acquisition expiry', acquired + ' close', null, { ...late, stall: 'acquire' }],
  ['owner state expiry', cancelled, null, { ...late, stall: 'state' }],
  ['failed length', known + ' length close', 'read/not-written', { ...follower, fail: ['length'] }],
  ['failed body', opened + ' close', 'read/not-written', { ...follower, fail: ['body'] }],
  ['failed reader and cleanup', read + ' readerClose close', 'read/not-written',
    { ...follower, fail: ['read', 'readerClose', 'close'], ...cleanup }],
  ['reader close fails', hit, 'close/not-written', { ...follower, fail: ['readerClose'], ...cleanup }],
  ['expiry during length', known + ' length close', null, { ...late, ...follower, stall: 'length' }],
  ['expiry opening body', opened + ' readerClose close', null, { ...late, ...follower, stall: 'body' }],
  ['expiry during read', read + ' readerClose close', null, { ...late, ...follower, stall: 'read' }],
  ['expiry during reader close', hit, null, { ...late, ...follower, stall: 'readerClose' }],
  ['insert plus close', inserted + ' close', 'insert/unknown', { fail: ['insert', 'close'], deliveries: 2, ...cleanup }],
  ['write and abandon fail', abandoned, 'write/unknown', { fail: ['write', 'abandon'], deliveries: 2, ...cleanup }],
  ['partial write then error', written + ' write abandon close', 'write/unknown',
    { chunk: 2, failWriteAt: 2, partial: 'Fe', deliveries: 2 }],
  ['writer close fails', filled, 'write/unknown', { fail: ['publish'], deliveries: 2, ...cleanup }],
  ['transaction close after publish', filled, 'close/committed', { fail: ['close'], deliveries: 2, ...cleanup }],
  ['expiry during insert', inserted + ' abandon close', null, { expired: true, stall: 'insert' }],
  ['expiry during partial write', abandoned, null, { expired: true, stall: 'write', chunk: 2, partial: 'Fe' }],
  ['expiry during uncertain insert', inserted + ' close', null,
    { expired: true, stall: 'insert', fail: ['insert', 'close'], ...cleanup }],
  ['expiry during cancel', cancelled, null, { expired: true, stall: 'cancel', path: '/cancel' }],
  ['expiry during publish', filled, null, { expired: true, stall: 'publish' }],
  ['trap while holding claim', known, null, { path: '/trap', trap: true }],
  ['fresh instance', filled, 'filled', { deliveries: 2 }]
];

async function recover(fx, native) {
  const wasm = path.join(fx.root, 'trap.wasm');
  fs.writeFileSync(wasm, native.wasm);
  const runner = await launch(wasm);
  try {
    const get = route => fetch(runner.service.baseUrl + route, { signal: AbortSignal.timeout(5000) });
    // A launcher 500 does not prove that the guest sent a response.
    const trap = await get('/trap');
    await trap.arrayBuffer();
    assert.equal(trap.status, 500);
    for (const expected of ['filled', 'Featured']) {
      const response = await get('/page');
      assert.deepEqual([response.status, await response.text()], [200, expected]);
    }
    console.log('ok - BOUND-03B Viceroy same-key recovery after trap, fresh fill and warm hit');
  } finally { await runner.close(); }
}

module.exports = async function faults(fx, compile) {
  const native = build(fx, compile);
  for (const [name, calls, body, options] of cases) {
    try {
      check(native, { deliveries: 1, ...options }, options.expired ? 504 : 200,
        options.expired ? 'Gateway Timeout' : body, calls);
    } catch (error) {
      console.error('failed bounded case', name);
      throw error;
    }
  }
  console.log('ok - BOUND-03B', cases.length, 'injected readiness, delivery, body and ownership cases');
  // Keep the wake fixed at 30 ms and move only one later synchronous call.
  // Each stall is charged to the request, even beyond the readiness cap.
  for (const stall of ['acquire', 'read', 'write', 'publish']) {
    const reading = stall === 'acquire' || stall === 'read';
    const now = check(native, { stall, stallMs: 300, leader: reading ? 'fill' : 'cancel',
      deliveries: reading ? 1 : 2 }, 200, reading ? 'Featured' : 'filled', reading ? hit : filled);
    assert.equal(now, 330000000n);
  }
  console.log('ok - injected post-ready stalls, 30 ms wake + 300 ms acquisition, read, write or publish');
  if (process.env.PULSE_VICEROY_BIN) await recover(fx, native);
  else console.log('skip - set PULSE_VICEROY_BIN for local trap recovery');
};
