'use strict';

// Host-owned accounting. No request/provider values enter observations. Retain
// only live owners, never an event history or a queue of observer deliveries.
const kinds = new Set(['fetch', 'config.get', 'secret.get', 'kv.get', 'kv.put', 'kv.read', 'kv.list',
  'kv.insertIfAbsent', 'kv.compareAndSwap', 'kv.delete', 'time.now', 'package.invoke', 'event.emit',
  'assets.lookup', 'grip.broadcast', 'jwt.verify']);
const clock = () => performance.now();
const counts = () => ({ started: 0, settled: 0, failed: 0, pending: 0, peak: 0, durationMs: 0 });

function createLauncherObservation(options) {
  const owners = new Set();
  const pendingEffects = new Set(), pendingCleanup = new Set();
  let sequence = 0, observerBusy = false, notifying = false;
  const totals = { requestsStarted: 0, requestsCompleted: 0, requestsFailed: 0,
    requestsCancelled: 0, deadlinesExceeded: 0, admissionRejected: 0, unknownWrites: 0, forcedDrains: 0,
    peakOwnedRequests: 0, lateSettlements: 0, observationsDropped: 0, observerErrors: 0 };
  const effects = counts(), cleanup = counts();
  let onIdle;
  function snapshot() {
    const now = clock();
    // Late registration can re-add an older owner after newer requests. Examine
    // only live owners; admission/settlement never scans or sorts the collection.
    let oldest = null;
    for (const owner of owners) if (oldest === null || owner.started < oldest) oldest = owner.started;
    const age = started => started === null ? null : Math.max(0, now - started);
    // Operations enter in monotonic start order and are removed at settlement.
    const pendingAge = pending => age(pending.values().next().value?.started ?? null);
    return Object.freeze({ ...totals, ownedRequests: owners.size, oldestOwnedRequestAgeMs: age(oldest),
      effects: Object.freeze({ ...effects, oldestPendingAgeMs: pendingAge(pendingEffects) }),
      cleanup: Object.freeze({ ...cleanup, oldestPendingAgeMs: pendingAge(pendingCleanup) }) });
  }
  function emit(value) {
    if (!options.onObservation) return;
    if (observerBusy || notifying) { totals.observationsDropped++; return; }
    notifying = true;
    try {
      const returned = options.onObservation(Object.freeze({ version: 'pulse.node-observation.v1', ...value }));
      if (returned && typeof returned.then === 'function') {
        // Async observers are not awaited. Only one may be outstanding; drop
        // subsequent notifications rather than retain unbounded promises.
        observerBusy = true;
        Promise.resolve(returned).catch(() => { totals.observerErrors++; }).finally(() => { observerBusy = false; });
      }
    } catch (_) { totals.observerErrors++; }
    finally { notifying = false; }
  }
  function begin(generation) {
    const requestId = ++sequence, start = clock();
    const ownEffects = counts(), ownCleanup = counts();
    const phases = { admissionMs: 0, executionMs: 0, responseMs: 0 };
    let phase = 'admissionMs', phaseStart = start, finished = false, cancellation, observed = 0;
    const owner = { started: start };
    owners.add(owner); totals.requestsStarted++;
    totals.peakOwnedRequests = Math.max(totals.peakOwnedRequests, owners.size);
    const identity = { requestId, generation, target: options.target };
    function detail(value) {
      if (!options.onObservation) return;
      if (observed++ >= options.maxObservationsPerRequest) { totals.observationsDropped++; return; }
      emit({ ...identity, ...value });
    }
    function release() {
      if (finished && ownEffects.pending === 0 && ownCleanup.pending === 0) {
        owners.delete(owner); onIdle?.();
      }
    }
    function track(type, kind, work) {
      const local = type === 'effect' ? ownEffects : ownCleanup;
      const global = type === 'effect' ? effects : cleanup;
      const pending = type === 'effect' ? pendingEffects : pendingCleanup;
      owners.add(owner);
      const started = clock(), operationId = ++local.started;
      const operation = { started };
      pending.add(operation);
      global.started++; local.pending++; global.pending++;
      local.peak = Math.max(local.peak, local.pending); global.peak = Math.max(global.peak, global.pending);
      detail({ type: type + '-started', kind, operationId });
      function settle(failed) {
        const durationMs = Math.max(0, clock() - started);
        pending.delete(operation);
        local.pending--; global.pending--; local.settled++; global.settled++;
        local.durationMs += durationMs; global.durationMs += durationMs;
        if (failed) { local.failed++; global.failed++; }
        if (finished) totals.lateSettlements++;
        detail({ type: type + '-settled', kind, operationId, outcome: failed ? 'failed' : 'completed', durationMs, late: finished });
        release();
      }
      let result;
      try { result = work(); }
      catch (error) { settle(true); throw error; }
      // Preserve synchronous provider preparation and cleanup semantics.
      let then;
      try { then = result?.then; } catch (error) { settle(true); throw error; }
      if (typeof then !== 'function') { settle(false); return result; }
      return Promise.resolve(result).then(value => { settle(false); return value; }, error => { settle(true); throw error; });
    }
    const scope = Object.freeze({
      effect(kind, work) { return track('effect', kinds.has(kind) ? kind : 'other', work); },
      cleanup(kind, work) { return track('cleanup', ['provider', 'body', 'capture', 'controller'].includes(kind) ? kind : 'other', work); },
      kvOutcome(event) {
        // No key, generation, namespace, value or provider exception is retained.
        if (event.mayHaveCommitted) { totals.unknownWrites++; detail({ type: 'write-outcome', outcome: 'unknown', mayHaveCommitted: true }); }
      },
      phase(next) {
        if (finished || !Object.hasOwn(phases, next)) return;
        const now = clock(); phases[phase] += Math.max(0, now - phaseStart); phase = next; phaseStart = now;
      },
      cancel(reason) {
        if (cancellation) return;
        cancellation = reason === 'deadline' ? 'deadline' : 'cancelled';
      },
      finish({ failed, status }) {
        if (finished) return;
        scope.phase(phase); finished = true;
        failed = failed || (status !== null && status >= 500);
        totals.requestsCompleted++;
        if (failed) totals.requestsFailed++;
        if (cancellation) totals.requestsCancelled++;
        if (cancellation === 'deadline') totals.deadlinesExceeded++;
        emit({ ...identity, type: 'request-completed', outcome: cancellation || (failed ? 'failed' : 'completed'),
          status, durationMs: Math.max(0, clock() - start), phases: Object.freeze({ ...phases }),
          effects: Object.freeze({ ...ownEffects }), cleanup: Object.freeze({ ...ownCleanup }) });
        release();
      }
    });
    return scope;
  }
  return Object.freeze({ begin, snapshot,
    hasCapacity() { return owners.size < options.maxConcurrentRequests; },
    isIdle() { return owners.size === 0; },
    onIdle(callback) { onIdle = callback; },
    drained(generation, forced) {
      if (forced) totals.forcedDrains++;
      emit({type:'drain-completed', generation, target:options.target, forced, pendingEffects:effects.pending, pendingCleanup:cleanup.pending, ownedRequests:owners.size});
    },
    reject(generation, reason) { totals.admissionRejected++; emit({ type: 'admission-rejected', generation, target: options.target, reason }); }
  });
}

module.exports = { createLauncherObservation };
