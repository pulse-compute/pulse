'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { compileCanonicalSource } = require('../../packages/compiler/src/canonical-api-compiler');
const { buildCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan');
const { compileFastlyNativePlatformCapabilitiesPlan } = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const { executeFastlyNativePlatformCapabilities } = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');
const { createConditionalKvAuthority } = require('../../../packages/provider-fastly/src/testing/conditional-kv-host');
const { admit, insertVector } = require('../kv/expiry/model.cjs');
const { seconds } = require('../kv/expiry/vectors.cjs');

function main() {
  const fileName = path.resolve(__dirname, '../kv/expiry/consumer.ts');
  const plan = buildCanonicalNativePlan(compileCanonicalSource(fs.readFileSync(fileName, 'utf8'), { fileName, strict: false }));
  const guest = compileFastlyNativePlatformCapabilitiesPlan(plan, {
    cwd: path.resolve(__dirname, '../../..'), bindings: { kv: { sessions: 'expiry' } },
    maxDurationMs: 20000, timeoutDiagnostics: true
  });
  const kv = guest.inspection.imports.filter(i => i.module === 'fastly_kv_store').map(i => i.name);
  assert.deepEqual(kv.sort(), ['insert', 'insert_wait', 'open']);
  assert.equal(guest.manifest.policy.javascriptRuntime, false);

  let now = 100, cases = 0;
  const authority = createConditionalKvAuthority(() => now);
  authority.stores.set('expiry', new Map());
  const stored = { status: 'stored' }, conflict = { status: 'conflict' };
  function run(command, fault = () => {}, expectedStatus = 200) {
    const calls = [];
    const { response } = executeFastlyNativePlatformCapabilities(guest, {
      request: { method: 'POST', body: JSON.stringify({ key: 'claim', value: 'v', ...command }) },
      conditionalKv: { authority, onCall(stage, data) { calls.push({ stage, data }); return fault(stage); } }
    });
    assert.equal(response.status, expectedStatus);
    cases++;
    return { result: expectedStatus === 200 ? JSON.parse(response.body) : null, seen: stage => calls.filter(c => c.stage === stage).map(c => c.data) };
  }
  for (const [operation, method] of [['claim', 'insertIfAbsent'], ['revoke', 'putExpiring']]) {
    for (const ttl of seconds) {
      const key = operation + ttl;
      const { result, seen } = run({ operation, ttl, key });
      assert.deepEqual(result, stored);
      for (const stage of ['open', 'body_new', 'body_write', 'insert', 'select', 'insert_wait']) assert.equal(seen(stage).length, 1, stage);
      const [write] = seen('insert');
      const candidate = admit(method, 'v', { ttl }), expected = insertVector(candidate);
      assert.equal(write.mask, expected.mask);
      assert.deepEqual(write.config, expected.config);
      assert.equal(write.key, key);
      assert.equal(write.wire.toString(), candidate.wire);
      assert.equal(authority.get('expiry', key).expiresAtMs, now + ttl * 1000);
    }
    for (const ttl of [undefined, null, true, '60', {}, [], 0, -1, 0.5, 1.2, 4294967296]) {
      const { result, seen } = run({ operation, ttl });
      assert.deepEqual(result, { status: 'not-stored', reason: 'invalid-ttl' });
      for (const stage of ['open', 'body_new', 'insert']) assert.equal(seen(stage).length, 0);
    }
    for (const [stage, fault, status, reason, sends] of [
      ['open', { status: 1 }, 'not-stored', 'configuration', 0],
      ['body_write', { written: 1 }, 'not-stored', 'protocol', 0],
      ['insert', { status: 1, commit: true }, 'unknown', 'transport', 1],
      ['insert', { readyDelayMs: 10001 }, 'unknown', 'timeout', 1],
      ['insert_wait', { status: 1, kvError: 1 }, 'unknown', 'transport', 1],
      ['insert', { kvError: 3 }, 'unknown', 'protocol', 1],
      ['insert', { kvError: 7 }, 'not-stored', 'throttled', 1]
    ]) {
      const key = 'error-' + cases;
      const { result, seen } = run({ operation, key, ttl: 60 }, s => s === stage ? fault : undefined);
      assert.deepEqual(result, { status, reason });
      assert.equal(seen('insert').length, sends);
      if (status === 'unknown' && reason !== 'protocol') {
        assert.equal(authority.get('expiry', key).expiresAtMs, now + 60000);
      }
    }
    // A failed completion can arrive before the timer is observed. Measure
    // dispatch independently of the result, including committed lost replies.
    for (const stage of ['open', 'body_new', 'body_write', 'insert', 'select', 'insert_wait']) {
      const sent = ['insert', 'select', 'insert_wait'].includes(stage);
      for (const delayMs of [9999, 10000, 10001, 20000]) {
        const key = 'late-' + cases, label = [operation, stage, delayMs].join('/');
        const { result, seen } = run({ operation, key, ttl: 60 },
          s => s === stage ? { delayMs, status: 1, commit: true } : undefined, delayMs === 20000 ? 504 : 200);
        assert.equal(seen(stage).length, 1, label);
        assert.equal(seen('insert').length, sent ? 1 : 0, label);
        assert.equal(Boolean(authority.get('expiry', key)), sent, label);
        if (delayMs < 20000) assert.deepEqual(result, {
          status: sent ? 'unknown' : 'not-stored',
          reason: delayMs >= 10000 ? 'timeout' : stage === 'open' ? 'configuration' : 'transport'
        }, label);
      }
    }
    for (const delayMs of [9999, 10000, 10001]) {
      const key = 'success-' + cases;
      const { result, seen } = run({ operation, key, ttl: 60 }, s => s === 'insert_wait' ? { delayMs } : undefined);
      assert.deepEqual(result, delayMs < 10000 ? stored : { status: 'unknown', reason: 'timeout' });
      assert.equal(seen('insert').length, 1);
      assert.ok(authority.get('expiry', key));
    }
    assert.deepEqual(run({ operation, ttl: 60 }, s => s === 'insert' ? { kvError: 4 } : undefined).result,
      operation === 'claim' ? conflict : { status: 'unknown', reason: 'protocol' });
  }
  const session = end => run({ operation: 'session', end, now: 40 });
  assert.deepEqual(session(40).result, { status: 'not-stored', reason: 'invalid-ttl' });
  assert.deepEqual(session(41).result, stored);
  const initial = authority.get('expiry', 'claim');
  now += 999;
  assert.deepEqual(session(640).result, conflict);
  assert.equal(authority.get('expiry', 'claim'), initial);
  now++;
  const race = run({ operation: 'race', ttl: 600 });
  assert.deepEqual([race.result.first.status, race.result.second.status].sort(), ['conflict', 'stored']);
  assert.deepEqual(race.result.revoke, stored);
  assert.deepEqual(race.seen('insert').map(x => x.ttl).sort((a,b) => a-b), [60, 600, 900]);
  assert.notEqual(authority.get('expiry', 'claim').generation, initial.generation);
  assert.deepEqual(run({ operation: 'revoke', ttl: 1 }).result, stored);
  now += 1000;
  assert.equal(authority.get('expiry', 'claim'), undefined);
  assert.deepEqual(session(41).result, stored);
  console.log('ok - ' + cases + ' Fastly Native Wasm expiry requests, atomic ADD/OVERWRITE vectors, admission, reuse and uncertain dispatch');
}

module.exports = { main };
if (require.main === module) main();
