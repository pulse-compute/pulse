'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const contract = require('../../packages/contracts/src/provider/host-extension');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const { sensor, wait, definitions, runtime } = require('../support/returning-sensor.cjs');
const report = '../../packages/cli/src/internal/report/';
const host = require(report + 'host-evidence');
const { sha256 } = require(report + 'data');
const { compareCapsules, parseComparison, serializeComparison } = require(report + 'comparison');
const { createCapsule, parseCapsule, serializeStoredCapsule } = require(report + 'capsule');

module.exports = function checkWaitReport(template, dir, cli, rehash) {
  const fx = sensor();
  const primary = template.artifacts.find(row => row.id === template.context.primaryArtifactId);
  // Capture the final compiled driver under a normal capsule envelope.
  // Execution observations still belong to the separate provider tests.
  function capture(capMs) {
    const { plan, options } = fx.compile('const value = await observe(ctx, 7); return ctx.text(value.status);', false, 'observe');
    const [artifact] = options.realizationArtifacts;
    const data = contract.returning.binding({ ...definitions.observe, wait: { ...wait, capMs } }, artifact.data.entry, runtime.observe);
    const realizationArtifacts = [{ ...artifact, data }];
    const selected = adapter.select(plan, { ...options, realizationArtifacts });
    const returningSha256 = contract.returning.grant(adapter.policy(selected, []).contributions);
    const native = platform.compileFastlyNativePlatformCapabilitiesPlan(plan,
      { ...options, realizationArtifacts, bindings: { returningSha256 } });
    const bytes = native.wasm, evidence = native.manifest.hostExtensions;
    const finalWasmSha256 = sha256(bytes);
    const capsule = JSON.parse(JSON.stringify(template).replaceAll(primary.sha256, finalWasmSha256));
    const artifactRow = capsule.artifacts.find(row => row.id === capsule.context.primaryArtifactId);
    artifactRow.bytes = bytes.length;
    const hostEvidence = host.capture(evidence, realizationArtifacts, artifactRow, bytes);
    host.addInventory(capsule, { hostEvidence, plan }, artifactRow.evidenceIds, () => null);
    return createCapsule(capsule);
  }
  let original, changed;
  try {
    original = capture(wait.capMs);
    changed = capture(wait.capMs + 1);
  } finally { fx.close(); }
  const stored = serializeStoredCapsule(original);
  const replay = parseCapsule(stored);
  assert(!stored.includes('__fixture_observe_run'));
  assert(!stored.includes('pulseReturningWait'));
  const [row] = replay.hostContributions, [audit] = replay.hostAudits;
  assert.deepEqual(row.definition.wait, wait);
  assert.equal(row.definition.runtimeSha256, sha256(runtime.observe));
  assert.equal(audit.returningGrantSha256, '573ecd6afa376762ec6d6a54fbad2496221d150483c28fade88079aad8d8cff0');
  assert.deepEqual(row.declaredImports.map(i => i.module), ['sensor', 'sensor', 'sensor']);
  assert.equal(audit.runtimeObservationCoverage.status, 'unavailable');
  assert.equal(compareCapsules(original, replay).sections.length, 0);
  const comparison = parseComparison(serializeComparison(compareCapsules(replay, changed)));
  for (const collection of ['hostContributions', 'hostAudits'])
    assert(comparison.sections.some(section => section.collection === collection));
  for (const edit of [
    (d, a) => delete a.returningGrantSha256, (d, a) => a.returningGrantSha256 = '0'.repeat(64),
    d => delete d.wait, d => d.wait.capMs++, d => d.wait.reserveMs++,
    d => d.runtimeSha256 = '0'.repeat(64), d => d.imports[0].parameters[0] = 'i64'
  ]) {
    const c = structuredClone(original);
    edit(c.hostContributions[0].definition, c.hostAudits[0]);
    assert.throws(() => rehash(c), { code: 'REPORT_HOST_IDENTITY' });
  }
  for (const alter of [w => w.version = 'bounded-wait.v2', w => delete w.capMs, w => w.reserveMs = 30001, w => w.handle = 1]) {
    const c = structuredClone(original);
    alter(c.hostContributions[0].definition.wait);
    assert.throws(() => parseCapsule(JSON.stringify(c)), { code: 'REPORT_SCHEMA' });
  }
  for (const name of ['select', 'clock_time_get', 'begin']) {
    const c = structuredClone(original);
    c.hostAudits[0].observedImports.find(i => i.name === name).parameters = ['i64'];
    assert.throws(() => createCapsule(c), { code: 'REPORT_HOST_IMPORT' });
  }
  fs.writeFileSync(path.join(dir, 'sensor.json'), stored);
  const result = cli(dir, ['report', '--artifact', 'sensor.json', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(parseCapsule(result.stdout).evidenceHash.value, replay.evidenceHash.value);
};
