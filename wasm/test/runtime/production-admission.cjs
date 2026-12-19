'use strict';
const assert = require('node:assert/strict');
const { normalizeOptions } = require('../../../packages/provider-node/src/server/config.js');
const { selectAdmissionPartition } = require('../../../packages/provider-node/src/server/admission.js');
const { createLauncherObservation } = require('../../../packages/provider-node/src/server/observation.js');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const input = () => ({ target: 'native', buildDir: 'unused', maxConcurrentRequests: 3, admission: {
  partitions: { foreground: 2, worker: 1 }, defaultPartition: 'foreground',
  routes: [{ partition: 'worker', pathPrefix: '/jobs' }, { partition: 'foreground', pathPrefix: '/jobs/read', method: 'GET' }]
} });
module.exports = async function admission() {
  const original = input(), options = normalizeOptions(original), policy = options.admission;
  original.admission.partitions.worker = 100; original.admission.routes[0].partition = 'foreground';
  assert.equal(policy.partitions.worker, 1); assert.ok(Object.isFrozen(policy) && Object.isFrozen(policy.routes[0]));
  assert.equal(selectAdmissionPartition(policy, 'POST', '/jobs'), 'worker');
  assert.equal(selectAdmissionPartition(policy, 'POST', '/jobs/child'), 'worker');
  assert.equal(selectAdmissionPartition(policy, 'POST', '/jobshop'), 'foreground');
  assert.equal(selectAdmissionPartition(policy, 'GET', '/jobs/read/one'), 'foreground');
  assert.equal(selectAdmissionPartition(policy, 'POST', '/jobs/read/one'), 'worker');
  const tied = input(); tied.admission.routes.push({ partition: 'foreground', pathPrefix: '/jobs', method: 'HEAD' });
  assert.equal(selectAdmissionPartition(normalizeOptions(tied).admission, 'HEAD', '/jobs'), 'foreground');
  const negatives = [
    p => { p.admission.partitions.worker = 0; }, p => { p.admission.partitions.worker = 1.5; },
    p => { p.admission.partitions.worker = 2; }, p => { p.admission.defaultPartition = 'missing'; },
    p => { p.admission.routes[0].partition = 'missing'; }, p => { p.admission.borrow = true; },
    p => { p.admission.routes[0].method = 'get'; }, p => { p.admission.routes[0].pathPrefix = '//jobs'; },
    p => { p.admission.routes[0].pathPrefix = '/jobs?secret'; }, p => { p.admission.routes[0].pathPrefix = '/a/../jobs'; },
    p => { p.admission.routes[0].pathPrefix = '/jobs/'; }, p => { p.admission.routes.push({ ...p.admission.routes[0] }); },
    p => { p.admission.routes.length = 129; }, p => { p.admission.routes = Array(1); },
    p => { p.admission.partitions = Object.fromEntries(Array.from({ length: 33 }, (_, n) => ['p' + n, 1])); },
    p => { p.admission.partitions = { 'invalid name': 3 }; }
  ];
  for (const mutate of negatives) { const bad = input(); mutate(bad); assert.throws(() => normalizeOptions(bad), TypeError); }
  let accessed = 0;
  for (const target of ['partitions', 'route', 'entry']) {
    const bad = input(), getter = { get() { accessed++; return 1; } };
    if (target === 'partitions') Object.defineProperty(bad.admission.partitions, 'worker', getter);
    else if (target === 'route') Object.defineProperty(bad.admission.routes[0], 'partition', getter);
    else Object.defineProperty(bad.admission.routes, '0', getter);
    assert.throws(() => normalizeOptions(bad), TypeError);
  }
  assert.equal(accessed, 0);
  const monitor = createLauncherObservation(options), worker = monitor.begin(1, 'worker');
  const pending = deferred(), effect = worker.effect('fetch', () => pending.promise);
  worker.finish({ failed: true, status: 504 }); monitor.drained(1, true);
  assert.equal(monitor.hasCapacity('worker'), false); assert.equal(monitor.hasCapacity('foreground'), true);
  assert.equal(monitor.hasCapacity('missing'), false);
  monitor.reject(2, 'capacity', 'worker');
  for (let i = 0; i < 10000; i++) {
    const foreground = monitor.begin(2, 'foreground'); foreground.effect('config.get', () => 1); foreground.finish({ failed: false, status: 200 });
  }
  let [front, work] = monitor.snapshot().partitions;
  assert.equal(front.ownedRequests, 0); assert.equal(front.requestsStarted, 10000);
  assert.equal(work.ownedRequests, 1); assert.equal(work.effects.pending, 1); assert.equal(work.admissionRejected, 1);
  pending.resolve(); await effect;
  assert.equal(monitor.hasCapacity('worker'), true);
  // Re-registering late work charges its original partition exactly once.
  const late = deferred(), cleanup = worker.cleanup('body', () => late.promise);
  assert.equal(monitor.hasCapacity('worker'), false);
  assert.equal(monitor.snapshot().partitions[1].ownedRequests, 1);
  late.resolve(); await cleanup;
  worker.finish({ failed: false, status: 200 });
  work = monitor.snapshot().partitions[1];
  assert.equal(work.ownedRequests, 0); assert.equal(work.availableRequests, 1);
  assert.equal(work.oldestOwnedRequestAgeMs, null); assert.equal(work.cleanup.oldestPendingAgeMs, null);
  assert.equal(work.requestsStarted, 1); assert.equal(work.peakOwnedRequests, 1);
  assert.ok(Object.isFrozen(monitor.snapshot().partitions) && Object.isFrozen(work.effects));
  const shared = createLauncherObservation(normalizeOptions({ target: 'native', buildDir: 'unused', maxConcurrentRequests: 1 }));
  assert.equal(shared.snapshot().partitions, undefined);
  const scope = shared.begin(1); assert.equal(shared.hasCapacity(), false); scope.finish({ failed: false, status: 200 }); assert.equal(shared.hasCapacity(), true);
  console.log('ok - admission policy: strict immutable config, deterministic routing, reserved capacity, late ownership, default compatibility and 10000 foreground completions');
};
