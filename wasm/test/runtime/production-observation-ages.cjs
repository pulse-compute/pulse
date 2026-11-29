'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

module.exports = async function observationAges() {
  // Isolate the monotonic clock without changing the production API or wall time.
  let now = 0;
  const context = { module: { exports: {} }, performance: { now: () => now } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../../../packages/provider-node/src/server/observation.js'), 'utf8'), context);
  const create = extra => context.module.exports.createLauncherObservation({ target: 'native', maxConcurrentRequests: 4, maxObservationsPerRequest: 0, ...extra });
  const ages = monitor => {
    const s = monitor.snapshot();
    assert.ok(Object.isFrozen(s) && Object.isFrozen(s.effects) && Object.isFrozen(s.cleanup));
    return [s.oldestOwnedRequestAgeMs, s.effects.oldestPendingAgeMs, s.cleanup.oldestPendingAgeMs];
  };
  const monitor = create();
  assert.deepEqual(ages(monitor), [null, null, null]);
  const first = monitor.begin(1), a = deferred(), b = deferred(), c = deferred();
  const ap = first.effect('fetch', () => a.promise);
  assert.deepEqual(ages(monitor), [0, 0, null], 'zero timestamp is a real start');
  now = 10;
  const second = monitor.begin(2), bp = second.effect('fetch', () => b.promise);
  now = 20;
  const cp = second.effect('fetch', () => c.promise);
  now = 30;
  const retained = monitor.snapshot();
  assert.deepEqual(ages(monitor), [30, 30, null]);
  b.resolve(); await bp;
  assert.deepEqual(ages(monitor), [30, 30, null], 'middle settlement cannot reset the oldest age');
  a.resolve(); await ap;
  assert.deepEqual(ages(monitor), [30, 10, null], 'effect age advances to the next pending operation');
  first.finish({ failed: false, status: 200 });
  assert.deepEqual(ages(monitor), [20, 10, null]);
  now = 40;
  assert.equal(retained.effects.oldestPendingAgeMs, 30, 'snapshots are point-in-time values');
  c.resolve(); await cp;
  assert.deepEqual(ages(monitor), [30, null, null]);
  const cleanup = deferred(), cleanupResult = second.cleanup('body', () => cleanup.promise);
  second.cancel('deadline'); second.finish({ failed: true, status: 504 });
  now = 50;
  monitor.drained(2, true);
  assert.deepEqual(ages(monitor), [40, null, 10], 'HTTP completion and forced drain keep cleanup ownership');
  // An older, fully released scope may register late cleanup after newer owners.
  const late = deferred(), lateResult = first.cleanup('provider', () => late.promise);
  now = 60;
  assert.deepEqual(ages(monitor), [60, null, 20], 'request age uses original admission, not reinsertion order');
  cleanup.reject(Error('private disposal failure')); await assert.rejects(cleanupResult, /private/);
  assert.deepEqual(ages(monitor), [60, null, 10]);
  late.resolve(); await lateResult;
  assert.deepEqual(ages(monitor), [null, null, null]);
  assert.equal(monitor.snapshot().ownedRequests, 0);

  // Every settlement path removes its timestamp, including synchronous errors,
  // hostile thenables, rejected promises and overlapping equal start times.
  const scope = monitor.begin(3);
  assert.throws(() => scope.effect('fetch', () => { throw Error('sync'); }), /sync/);
  assert.throws(() => scope.cleanup('body', () => ({ get then() { throw Error('getter'); } })), /getter/);
  await assert.rejects(scope.effect('fetch', () => ({ then(_resolve, reject) { reject(Error('thenable')); } })), /thenable/);
  const tieA = deferred(), tieB = deferred();
  const tiedA = scope.effect('fetch', () => tieA.promise), tiedB = scope.effect('fetch', () => tieB.promise);
  tieA.resolve(); await tiedA;
  now = 70; assert.deepEqual(ages(monitor), [10, 10, null]);
  tieB.resolve(); await tiedB;
  scope.finish({ failed: false, status: 200 });
  assert.deepEqual(ages(monitor), [null, null, null]);

  // Detail suppression and a stalled observer cannot suppress status ages.
  const observer = deferred(); let deliveries = 0;
  const dropped = create({ onObservation() { deliveries++; return observer.promise; } });
  const held = dropped.begin(1), transport = deferred();
  const transportResult = held.effect('fetch', () => transport.promise);
  held.finish({ failed: false, status: 200 });
  now = 80;
  const newer = dropped.begin(2);
  newer.effect('config.get', () => 'private'); newer.finish({ failed: false, status: 200 });
  assert.equal(deliveries, 1); assert.ok(dropped.snapshot().observationsDropped > 0);
  assert.deepEqual(ages(dropped), [10, 10, null]);
  // High turnover behind an old pending operation must neither reset its age
  // nor leave a stale age/counter once it settles. No timer advances are needed.
  for (let i = 0; i < 10000; i++) {
    const next = dropped.begin(2);
    next.effect('config.get', () => i); next.cleanup('controller', () => undefined);
    next.finish({ failed: false, status: 200 });
  }
  now = 90;
  assert.deepEqual(ages(dropped), [20, 20, null]);
  assert.equal(dropped.snapshot().ownedRequests, 1); assert.equal(dropped.snapshot().effects.pending, 1);
  transport.resolve(); await transportResult;
  observer.resolve(); await observer.promise;
  assert.deepEqual(ages(dropped), [null, null, null]);
  assert.ok(!JSON.stringify(dropped.snapshot()).includes('private'));
  console.log('ok - observation ages: monotonic clocks, out-of-order/equal starts, late registration, drain generations, dropped observers, failure settlement and 10000-owner churn');
};
