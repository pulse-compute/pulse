'use strict';

const assert = require('node:assert/strict');
const { admit, accept, complete, dispatch, reclaim, insertVector } = require('./model.cjs');
const contract = require('./contract.json');
const k1 = require('../k1/reference.cjs');

assert.equal(contract.status, 'design-only');
assert.deepEqual(contract.dispatch, { maxMutations: 1, automaticRetries: 0, preliminaryReads: 0 });
assert.deepEqual(contract.qualification, {
  'node-native': 'reference-pending', 'node-javascript': 'reference-pending',
  'fastly-native': 'abi-and-hosted-pending', 'fastly-javascript': 'unsupported',
});
assert.deepEqual(contract.wire.fields, ['__pulseKv', 'value']);
assert.equal(contract.duration.unit, 'seconds');
assert.equal(contract.duration.anchor, 'authority-acceptance');

const insert = 'insertIfAbsent', put = 'putExpiring';
const seconds = [1, 60, 600, 900, 3600, 28800, 0xffffffff];
const invalid = [0, -0, -1, 0.5, 1.1, 0x100000000, Number.MAX_SAFE_INTEGER + 1,
  NaN, Infinity, -Infinity, undefined, null, '60', true, 60n, [], {}, new Number(60)];
const malformed = [undefined, null, 60, [], {}, { ttlMs: 60 }, { ttl: 60, extra: true },
  { ttl: 60, [Symbol()]: 1 }, Object.create({ ttl: 60 }), Object.defineProperty({}, 'ttl', { value: 60 }),
  { get ttl() { throw new Error('Unexpected accessor execution'); } }];
const refused = reason => ({ status: 'not-stored', reason });
assert.deepEqual(admit(insert, '1'), { kind: 'kv.insertIfAbsent' });
assert.deepEqual(admit(put, '1'), refused('invalid-options'));
assert.deepEqual(contract.writes[insert].results, ['stored', 'conflict', 'not-stored', 'unknown']);
assert.deepEqual(contract.writes[put].results, ['stored', 'not-stored', 'unknown']);
for (const [method, kind, mode] of [[insert, 'kv.insertIfAbsentExpiring', 1], [put, 'kv.putExpiring', 0]]) {
  const until = (end, now) => admit(method, { ttl: 'application data' }, { ttl: end - now });
  assert.deepEqual(until(101, 101), refused('invalid-ttl'));
  assert.deepEqual(until(101, 102), refused('invalid-ttl'));
  const remaining = until(101, 100);
  assert.equal(remaining.ttl, 1);
  assert.deepEqual(k1.decode(Buffer.from(remaining.wire)), { ttl: 'application data' });
  assert.deepEqual(admit(method, '1', { ttl: 1 }, {}), refused('invalid-options'));
  for (const options of malformed) assert.deepEqual(admit(method, '1', options), refused('invalid-options'));
  for (const ttl of invalid) assert.deepEqual(admit(method, '1', { ttl }), refused('invalid-ttl'));
  for (const ttl of seconds) {
    const candidate = admit(method, null, { ttl });
    assert.deepEqual(candidate, { kind, ttl, wire: '{"__pulseKv":1,"value":null}' });
    const { mask, config } = insertVector(candidate);
    assert.equal(mask, 0x10);
    assert.equal(mask & contract.fastlyInsert.generationMask, 0);
    const expected = Buffer.alloc(32);
    expected.writeUInt32LE(mode, 0);
    expected.writeUInt32LE(ttl, 16);
    assert.deepEqual(config, expected);
    assert.equal(accept(null, candidate, 1234, 'first').state.expiresAtMs, 1234 + ttl * 1000);
  }
}

const value = { record: { id: 'original' } }, options = { ttl: 60 };
const add = admit(insert, value, options);
value.record.id = 'changed';
options.ttl = 1;
assert(Object.isFrozen(add));
const initial = accept(null, add, 500, 'first');
assert.deepEqual(initial.result, { status: 'stored' });
assert.equal(initial.state.expiresAtMs, 60500);
assert.equal(k1.observation(initial.state).value.record.id, 'original');
const replacement = admit(insert, 'new', { ttl: 900 });
const storedNull = accept(null, admit(insert, null, { ttl: 1 }), 0, 'n').state;
assert.equal(accept(storedNull, replacement, 999, 'other').result.status, 'conflict');
const conflict = accept(initial.state, replacement, 60499, 'unused');
assert.deepEqual(conflict.result, { status: 'conflict' });
assert.equal(conflict.state, initial.state);
assert.equal(reclaim(initial.state, 60499, 'first'), initial.state);
assert.equal(reclaim(initial.state, 60500, 'first'), null);

// Both linearizations at the deadline, with the same authority and key.
for (const [first, second] of [[add, replacement], [replacement, add]]) {
  const winner = accept(initial.state, first, 60500, 'second');
  const loser = accept(winner.state, second, 60500, 'unused');
  assert.equal(winner.result.status, 'stored');
  assert.equal(loser.result.status, 'conflict');
  assert.equal(loser.state, winner.state);
  assert.equal(winner.state.wire, first.wire);
  assert.equal(winner.state.expiresAtMs, 60500 + first.ttl * 1000);
  assert.equal(reclaim(winner.state, 60501, 'first'), winner.state);
}
const late = accept(initial.state, replacement, 60501, 'unused', false);
assert.deepEqual(late.result, { status: 'conflict' });
assert.equal(late.state, initial.state);
const vacant = reclaim(late.state, 70000, 'first');
assert.equal(accept(vacant, replacement, 70000, 'second', false).result.status, 'stored');

const revoke = admit(put, '1', { ttl: 28800 });
const mark = accept(null, revoke, 1000, 'm1');
const refresh = accept(mark.state, revoke, 2000, 'm2');
assert.deepEqual(refresh.result, { status: 'stored' });
assert.equal(refresh.state.wire, mark.state.wire);
assert.equal(refresh.state.expiresAtMs, mark.state.expiresAtMs + 1000);
assert.equal(reclaim(refresh.state, mark.state.expiresAtMs, 'm1'), refresh.state);

const legacy = ['kv.get', 'kv.put', 'kv.insertIfAbsent', 'kv.compareAndSwap'];
for (const candidate of [add, revoke]) {
  const other = candidate === add ? revoke : add;
  const calls = [];
  let committed;
  const primitives = {
    'kv.put'() { calls.push('kv.put'); },
    'kv.insertIfAbsent'() { calls.push('kv.insertIfAbsent'); },
    [candidate.kind](accepted) {
      calls.push(accepted.kind);
      committed = accept(null, accepted, 100, 'accepted');
      throw new Error('Lost acknowledgement');
    },
  };
  assert.throws(() => dispatch(candidate, [...legacy, other.kind], primitives), /Unsupported capability/);
  assert.deepEqual(dispatch(candidate, [...legacy, candidate.kind], { ...primitives, [candidate.kind]: undefined }), refused('configuration'));
  assert.deepEqual(calls, []);
  assert.deepEqual(dispatch(candidate, [candidate.kind], primitives), { status: 'unknown', reason: 'transport' });
  assert.deepEqual(calls, [candidate.kind]);
  assert.equal(committed.state.wire, candidate.wire);
  assert.equal(committed.state.expiresAtMs, 100 + candidate.ttl * 1000);
}

const reply = kvError => ({ dispatched: true, hostStatus: 0, kvError });
assert.deepEqual(complete(add, reply(4)), { status: 'conflict' });
assert.deepEqual(complete(revoke, reply(4)), { status: 'unknown', reason: 'protocol' });
for (const candidate of [add, revoke]) {
  assert.deepEqual(complete(candidate, { ...reply(4), hostStatus: 1 }), { status: 'unknown', reason: 'transport' });
  assert.deepEqual(complete(candidate, reply(1)), { status: 'stored' });
  assert.deepEqual(complete(candidate, reply(2)), refused('rejected'));
  assert.deepEqual(complete(candidate, reply(3)), { status: 'unknown', reason: 'protocol' });
  assert.deepEqual(complete(candidate, reply(6)), { status: 'unknown', reason: 'unavailable' });
  assert.deepEqual(complete(candidate, reply(undefined)), { status: 'unknown', reason: 'protocol' });
  assert.deepEqual(complete(candidate, { dispatched: false, reason: 'configuration' }), refused('configuration'));
  assert.deepEqual(complete(candidate, { dispatched: false, reason: 'timeout' }), refused('timeout'));
  for (const reason of ['timeout', 'transport']) {
    assert.deepEqual(complete(candidate, { ...reply(1), hostStatus: 1, reason }), { status: 'unknown', reason });
  }
  for (const dispatched of [false, true]) {
    assert.deepEqual(complete(candidate, { dispatched, cancelled: true }), { lifecycle: 'cancelled', mayHaveCommitted: dispatched });
  }
}
console.log(JSON.stringify({ proof: contract.version, status: 'passed', durationVectors: seconds.length,
  invalidDurations: invalid.length, malformedOptions: malformed.length, expiryOrders: 2,
  publicRuntimeSupport: false, providerReality: false }));
