'use strict';
const assert = require('node:assert/strict');
const { distribution, union, trend, validate } = require('./metrics.cjs');
assert.equal(union([[0, 10], [2, 5], [8, 15], [20, 25]]), 20);
assert.equal(union([]), 0);
assert.throws(() => union([[3, 2]]));
assert.equal(distribution([10, 1, 3, 2]).p50, 2);
assert.equal(distribution([10, 1, 3, 2]).p99, 10);
assert.equal(distribution([]).count, 0);
assert.throws(() => distribution([NaN]));
assert.equal(trend([{ atMs: 0, memory: { heapUsed: 10 } }, { atMs: 60000, memory: { heapUsed: 30 } }]).heapBytesPerMinute, 20);
const clean = { activeRequests: 0, sockets: 0, pendingEffects: 0, records: 0, injectedWaits: 0, resources: { PipeWrap: 1 } };
const report = { cycles: 3, phaseMs: 10000,
  phases: Array.from({ length: 3 }, () => ['normal', 'contention', 'outage', 'recovery'].map(name => ({ name, elapsedMs: 10000, offered: 1, backlogEnd: name === 'outage' ? 1 : 0, workerFailures: name === 'outage' ? 1 : 0, projected: 1 }))).flat(),
  jobs: { accepted: 1, projected: 1, remaining: 0, reconciled: 1 },
  host: { lostAcknowledgements: 1, outageRejections: 1, commandCommits: 1, projectionCommits: 1 },
  quiet: ['baseline', 'cycle-0', 'cycle-1', 'cycle-2', 'cooldown'].map(label=>({label,...structuredClone(clean)})), cleanup: clean, cpuProfile: { samples: 1 }, nativeQualified: false, hostedQualified: false };
validate(report);
for (const corrupt of [
  r => r.quiet.pop(), r => r.phases.pop(), r => r.phases[2].workerFailures = 0, r => r.jobs.projected = 0,
  r => r.host.commandCommits++, r => r.host.projectionCommits++, r => r.host.lostAcknowledgements = 0,
  r => r.quiet[1].pendingEffects++, r => r.quiet[1].records++, r => r.quiet[1].resources.Timeout = 1,
  r => r.cleanup.sockets++, r => r.nativeQualified = true
]) { const bad = structuredClone(report); corrupt(bad); assert.throws(() => validate(bad)); }
console.log('STAB-04 attribution and evidence rejection controls passed');

const native = structuredClone(report);
native.status = 'passed'; native.target = 'node-native'; native.nativeQualified = true;
native.native = { started: 10, completed: 10, closed: 10, disposed: 10, guestMemoryBytes: 2097152, maxTerminalValueHandles: 20, wasmSha256: 'a'.repeat(64) };
for (const point of [...native.quiet, native.cleanup]) Object.assign(point, { native: {...native.native}, activeCaptures: 0, activeResponseBodies: 0, memory: {rss: 1, heapUsed: 1, external: 1, arrayBuffers: 1} });
for (const phase of native.phases) Object.assign(phase, { recoveredBacklogMs: 1, serverMs: {count: 1}, injectedWaitMs: {max: 10}, latency: {'/api/command': {success: {count: 1}}, '/static/index.html': {success: {count: 1}}} });
validate(native, 'native');
assert.throws(() => validate(native));
assert.throws(() => validate(report, 'native'));
for (const corrupt of [
  r => r.target = 'node-javascript', r => r.native.closed--, r => r.native.disposed--,
  r => r.native.completed--, r => r.native.guestMemoryBytes++, r => r.native.wasmSha256 = '',
  r => r.quiet[2].native.closed--, r => r.cleanup.activeCaptures++, r => r.cleanup.activeResponseBodies++,
  r => r.quiet[1].memory.rss = NaN, r => r.cleanup.records++, r => r.phases[3].recoveredBacklogMs = null,
  r => r.phases[1].injectedWaitMs.max = 0, r => r.phases[0].latency['/api/command'].success.count = 0,
  r => r.hostedQualified = true
]) { const bad = structuredClone(native); corrupt(bad); assert.throws(() => validate(bad, 'native')); }
console.log('STAB-04 Native lifecycle, recovery, target and memory evidence rejection controls passed');
