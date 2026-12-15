'use strict';

// Independent BOUND-00 decision examples. No Wasm, host imports or package API.
// Times are relative monotonic nanoseconds. D is the original request deadline.
const assert = require('node:assert/strict');
const ms = 1_000_000n;
const maxClock = (1n << 63n) - 1n;
const min = (a, b) => a < b ? a : b;

function cutoff(start, D, capMs, reserveMs) {
  for (const x of [capMs, reserveMs])
    assert(Number.isSafeInteger(x) && x >= 0 && x <= 30000);
  assert(0n <= start && start < D && D <= maxClock);
  // Clamp differences before addition, even next to the signed clock ceiling.
  const room = D - start - BigInt(reserveMs) * ms;
  return start + (room <= 0n ? 0n : min(room, BigInt(capMs) * ms));
}

function decision(D, end, last, now, signal) {
  if (now === null || now < last || now >= D) return 'fence';
  if (signal === 'start' && end - now < ms) return 'skip';
  if (signal === 'failed') return 'error';
  if (signal === 'elapsed' || now >= end) return 'timeout';
  if (signal === 'ready') return 'ready';
  const ticks = (end - now) / ms;
  return ticks === 0n ? 'skip' : Number(ticks);
}

// Unstarted calls use the same calculation. After dispatch skip/timeout/error
// requires independent release of the still-owned pending resource.
const D = 2000n * ms;
const cap = cutoff(0n, D, 150, 250);
const reduced = cutoff(1650n * ms, D, 150, 250);
assert.equal(cap, 150n * ms);
assert.equal(reduced, 1750n * ms);
assert.equal(cutoff(1800n * ms, D, 150, 250), 1800n * ms);
assert.equal(cutoff(0n, D, 0, 0), 0n);
assert.equal(cutoff(maxClock - ms, maxClock, 150, 0), maxClock);
for (const bad of [-1, 0.5, 30001, Infinity, NaN, '10'])
  for (const limits of [[bad, 0], [0, bad]]) assert.throws(() => cutoff(0n, D, ...limits));

const samples = [
  // cutoff, previous sample, new sample, signal, expected decision or select ticks
  [0n, 0n, 0n, 'start', 'skip'],
  [ms - 1n, 0n, 0n, 'start', 'skip'],
  [D, D, D, 'start', 'fence'],
  [cap, 0n, 0n, 'pending', 150],
  [cap, 0n, 40n * ms + 1n, 'pending', 109],
  [cap, 40n * ms + 1n, cap - 1n, 'pending', 'skip'],
  [cap, 0n, cap - 1n, 'ready', 'ready'],
  [cap, 1n, cap - 1n, 'elapsed', 'timeout'],
  [cap, 0n, cap, 'ready', 'timeout'],
  [cap, cap, cap + 1n, 'ready', 'timeout'],
  [cap, 0n, cap, 'failed', 'error'],
  [cap, 0n, null, 'ready', 'fence'],
  [cap, 10n, 9n, 'ready', 'fence'],
  [reduced, 1650n * ms, 1650n * ms, 'pending', 100],
  [reduced, 1650n * ms, 1700n * ms, 'pending', 50],
  [D, D - ms, D, 'ready', 'fence'],
  [cap, cap, D, 'failed', 'fence'],
  [cap, cap, D + 1n, 'pending', 'fence']
];
for (const [end, last, now, signal, want] of samples)
  assert.equal(decision(D, end, last, now, signal), want);
console.log('BOUND-00 decision examples passed (reference arithmetic only)');
