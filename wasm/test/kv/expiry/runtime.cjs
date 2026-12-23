'use strict';

const assert = require('node:assert/strict');
const host = require('../../../../packages/runtime/src/host');
const { createNodeKvReference } = require('../../../../packages/provider-node/src/runtime/conditional-kv');
const { seconds, invalid, malformed } = require('./vectors.cjs');

module.exports = async function proveRuntimeExpiry() {
  const refused = reason => ({ status: 'not-stored', reason });
  const stored = { status: 'stored' };
  const missing = { status: 'not-found' };
  let preparations = 0, fallbacks = 0;
  const legacy = host.createJavascriptEffectExecution({ capabilities: { kv: () => ({
    insertIfAbsent() { fallbacks++; }, put() { fallbacks++; }
  }) } });
  for (const kind of ['kv.insertIfAbsentExpiring', 'kv.putExpiring']) {
    const effect = { kind, namespace: 'n', key: 'private-key', value: 'private-data', options: { ttl: 60 } };
    const attempt = options => host.executeConditionalKv({ ...effect, options }, () => { preparations++; });
    for (const options of malformed) assert.deepEqual(await attempt(options), refused('invalid-options'));
    for (const ttl of invalid) assert.deepEqual(await attempt({ ttl }), refused('invalid-ttl'));
    assert.deepEqual(await legacy.dispatch(effect), refused('configuration'));
    assert.deepEqual(await host.executeConditionalKv(effect, () => { throw new Error(); }), refused('unavailable'));
    assert.deepEqual(await host.executeConditionalKv(effect, () => () => { throw new Error(); }),
      { status: 'unknown', reason: 'transport' });
    assert.deepEqual(host.normalizeConditionalKvResult(effect, { status: 'conflict' }),
      kind === 'kv.putExpiring' ? { status: 'unknown', reason: 'protocol' } : { status: 'conflict' });
    for (const ttl of seconds) {
      let time = 123;
      const ref = createNodeKvReference({ kvNowMs: () => time });
      const options = { ttl }, value = { ttl: 'user field' };
      const admitted = host.admitConditionalKv({ ...effect, options, value });
      options.ttl = 0;
      value.ttl = 'changed';
      assert(Object.isFrozen(admitted.options));
      time += 321; // Acceptance time, independent of effect admission.
      assert.deepEqual(await host.executeConditionalKv(admitted, ref.prepareConditionalKv), stored);
      time += ttl * 1000 - 1;
      assert.deepEqual(ref.kv('n').get(effect.key), { ttl: 'user field' });
      time++;
      assert.equal(ref.kv('n').get(effect.key), undefined);
    }
  }
  assert.equal(preparations, 0);
  assert.equal(fallbacks, 0);
  assert.doesNotMatch(JSON.stringify(legacy.summary()), /private-key|private-data/);
  await legacy.close();

  let time = 0;
  const ref = createNodeKvReference({ kvNowMs: () => time });
  const store = ref.kv('a'), other = ref.kv('b');
  const short = { ttl: 1 };
  assert.deepEqual(await store.insertIfAbsent('a', 1, undefined), refused('invalid-options'));
  assert.deepEqual(await store.putExpiring('a', 1), refused('invalid-options'));
  assert.deepEqual(await store.putExpiring('a', 1, short, {}), refused('invalid-options'));
  assert.deepEqual(await store.insertIfAbsent('a', 1, short, {}), refused('invalid-options'));
  for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) assert.deepEqual(await store.insertIfAbsent(key, null, short), stored);
  const original = await store.getVersioned('a');
  assert.deepEqual(await store.insertIfAbsent('a', 1), { status: 'conflict' });
  assert.deepEqual(await other.insertIfAbsent('a', 1), stored);
  assert.equal(store.put('c', 'persistent'), true);
  assert.deepEqual(await store.compareAndSwap('d', (await store.getVersioned('d')).generation, 2), stored);
  assert.deepEqual(await store.delete('e'), { status: 'deleted' });
  assert.deepEqual(await store.insertIfAbsent('e', 3), stored);
  const page = await store.list({ limit: 1 });
  assert.deepEqual(page.keys, ['a']);
  time = 999;
  assert.deepEqual(await store.putExpiring('f', null, short), stored);
  time++;
  assert.deepEqual(await store.list({ limit: 4, cursor: page.cursor }),
    { status: 'listed', keys: ['c', 'd', 'e', 'f'], cursor: null });
  assert.deepEqual(await store.delete('b'), missing);
  assert.deepEqual(await store.getVersioned('a'), missing);
  assert.equal(other.get('a'), 1);
  assert.equal(store.get('c'), 'persistent');
  assert.deepEqual(await store.compareAndSwap('a', original.generation, 'stale'), { status: 'conflict' });
  assert.deepEqual(await store.insertIfAbsent('a', 4), stored);
  assert.notEqual((await store.getVersioned('a')).generation, original.generation);
  time = 1999;
  assert(!ref.legacyStores().get('a').has('f'));
  assert.deepEqual(await store.getVersioned('f'), missing);
  time = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(await store.putExpiring('a', 5, short), refused('configuration'));
  assert.equal(store.get('a'), 4);
  console.log('ok - KV expiry admissions, deadlines, independent namespaces, live views and replacement');
};
