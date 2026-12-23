'use strict';

const assert = require('node:assert/strict');
const { createNodeKvReference } = require('../../../../packages/provider-node/src/runtime/conditional-kv');
const { NODE_PROVIDER_DESCRIPTOR } = require('../../../../packages/provider-node/src/runtime/canonical-api-runtime');
const fastlyKv = require('../../../../packages/provider-fastly/src/build/kv-native');
const { assertFastlySupports, FASTLY_PROVIDER_DESCRIPTOR: descriptor } = require('../../../../packages/provider-fastly/src/provider-contract');
const { createProviderLoweringPlan } = require('../../../packages/contracts/src/provider/canonical-provider');
const { compileCanonicalSource } = require('../../../packages/compiler/src/canonical-api-compiler');

module.exports = async function proveExpiry({ metadata, plan, runner }) {
  const kinds = ['kv.insertIfAbsentExpiring', 'kv.putExpiring'];
  const lowering = createProviderLoweringPlan(metadata, NODE_PROVIDER_DESCRIPTOR);
  for (const kind of kinds) {
    assert(plan.effects.some(effect => effect.kind === kind));
    assert(lowering.requirements.includes(kind));
    assert(fastlyKv.KV_CONDITIONAL_KINDS.includes(kind));
    assert.deepEqual(fastlyKv.kvImports(kind), fastlyKv.kvImports('kv.insertIfAbsent'));
    assert(metadata.providerOperations.some(op => op.capability === kind));
  }
  assert(!lowering.requirements.includes('kv.insertIfAbsent'));
  assertFastlySupports(metadata);
  for (const missing of kinds) {
    assert.throws(() => createProviderLoweringPlan(metadata, {
      ...descriptor, capabilities: descriptor.capabilities.filter(kind => kind !== missing)
    }), error => error.code === 'PULSE_PROVIDER_CAPABILITY_UNSUPPORTED' && error.detail.missing.includes(missing));
  }

  for (const call of [
    "ctx.kv('s').putExpiring('k',1)", "ctx.kv('s').put('k',1,{ttl:60})",
    "ctx.kv('s').insertIfAbsent('k',1,{})", "ctx.kv('s').insertIfAbsent('k',1,undefined)",
    "ctx.kv('s').insertIfAbsent('k',1,{ttl:60,other:1})", "ctx.kv('s').putExpiring('k',1,{ttlMs:60})",
    "ctx.kv(ctx.req.header('s')).insertIfAbsent('k',1,{ttl:60})"
  ]) {
    assert.throws(() => compileCanonicalSource(
      'export default async function h(ctx) { const r = await ' + call + '; return ctx.json(r); }',
      { fileName: 'invalid-expiry.ts', strict: false }), call);
  }

  const targets = ['javascript', 'native', 'generator'];
  const stored = { status: 'stored' };
  const conflict = { status: 'conflict' };
  for (const target of targets) {
    let now = 100, sends = 0;
    const ref = createNodeKvReference({ kvNowMs: () => now, kvHooks: {
      dispatch() { sends++; },
      afterCommit(effect) { if (effect.key === 'lost') throw new Error('Lost acknowledgement'); }
    } });
    const store = ref.kv('sessions');
    const run = runner(target);
    const invoke = async (operation, input = {}) => (await run({
      operation, key: 'claim', value: 'original', ttl: 1, ...input
    }, ref)).body;

    for (const operation of ['claim', 'revoke']) {
      for (const ttl of [0, -1, 0.5, 0x100000000, '1', null]) {
        assert.deepEqual(await invoke(operation, { ttl }), { status: 'not-stored', reason: 'invalid-ttl' });
      }
    }
    assert.deepEqual(await invoke('session', { end: 40, now: 40 }), { status: 'not-stored', reason: 'invalid-ttl' });
    assert.equal(sends, 0);
    assert.deepEqual(await invoke('session', { end: 41, now: 40 }), stored);
    const original = await store.getVersioned('claim');
    now = 1099;
    assert.deepEqual(await invoke('claim', { value: 'other', ttl: 600 }), conflict);
    assert.deepEqual(await store.getVersioned('claim'), original);
    now = 1100;
    const race = await invoke('race', { ttl: 60 });
    assert.deepEqual([race.first.status, race.second.status].sort(), ['conflict', 'stored']);
    assert.deepEqual(race.revoke, stored);
    const winner = await store.getVersioned('claim');
    assert.notEqual(winner.generation, original.generation);
    assert.equal(winner.value, race.first.status === 'stored' ? 'a' : 'b');
    assert.deepEqual(await store.compareAndSwap('claim', original.generation, 'stale'), conflict);
    assert.deepEqual(await invoke('revoke', { value: 'marker', ttl: 3600 }), stored);
    now += 60000;
    assert.equal(store.get('claim'), 'marker');
    now += 3540000;
    assert.equal(store.get('claim'), undefined);

    for (const operation of ['claim', 'revoke']) {
      const before = sends;
      assert.deepEqual(await invoke(operation, { key: 'lost' }), { status: 'unknown', reason: 'transport' });
      assert.equal(sends, before + 1);
      assert.equal(store.get('lost'), 'original');
      now += 1000;
      assert.equal(store.get('lost'), undefined);
    }
    console.log('ok - KV expiry through ' + target + ', single dispatch, replacement and expiry race');
  }

  let time = 0;
  const ref = createNodeKvReference({ kvNowMs: () => time });
  const runAll = () => Promise.all(targets.map(target =>
    runner(target)({ operation: 'claim', key: 'shared', ttl: 1, value: target }, ref)));
  for (const instant of [0, 1000]) {
    time = instant;
    const results = await runAll();
    assert.deepEqual(results.map(r => r.body.status).sort(), ['conflict', 'conflict', 'stored']);
    assert.equal(ref.kv('sessions').get('shared'), targets[results.findIndex(r => r.body.status === 'stored')]);
  }
};
