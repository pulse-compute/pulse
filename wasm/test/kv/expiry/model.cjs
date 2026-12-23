'use strict';

// Pure specification for one physical key. No timers, storage, SDK or runtime
// dispatch. The caller supplies an authority instant and a fresh generation.
const { encode, outcome } = require('../k1/reference.cjs');
const { duration, writes, fastlyInsert } = require('./contract.json');
const refusal = reason => ({ status: 'not-stored', reason });

// Model arity separately from value. An explicit undefined cannot fall through
// to an ordinary insert. Key and value validity follow the existing KV contract.
function admit(method, value, ...args) {
  if (method === 'insertIfAbsent' && args.length === 0) return { kind: 'kv.insertIfAbsent' };
  if (!Object.hasOwn(writes, method)) throw new TypeError('Unexpected expiry operation');
  const options = args[0];
  if (args.length !== 1 || !options || typeof options !== 'object' || Array.isArray(options) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(options)) || Reflect.ownKeys(options).length !== 1) {
    return refusal('invalid-options');
  }
  const field = Object.getOwnPropertyDescriptor(options, duration.option);
  if (!field?.enumerable || !Object.hasOwn(field, 'value')) return refusal('invalid-options');
  const ttl = field.value;
  if (!Number.isInteger(ttl) || ttl < duration.integerMin || ttl > duration.integerMax) return refusal('invalid-ttl');
  return Object.freeze({ kind: writes[method].capability, ttl, wire: encode(value).toString('utf8') });
}

function operation(candidate) {
  const op = Object.values(writes).find(row => row.capability === candidate.kind);
  if (!op) throw new TypeError('Expected an admitted expiring write');
  return op;
}

// The Node reference reclaims at equality. A hosted authority may reclaim later.
// A delayed cleanup record for an older incarnation cannot retire a replacement.
function reclaim(state, nowMs, generation) {
  return state && state.generation === generation && nowMs >= state.expiresAtMs ? null : state;
}

function accept(state, candidate, nowMs, generation, eager = true) {
  const op = operation(candidate);
  const current = eager ? reclaim(state, nowMs, state?.generation) : state;
  if (op.predicate === 'absent' && current) return { state: current, result: { status: 'conflict' } };
  const expiresAtMs = nowMs + candidate.ttl * 1000;
  if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(expiresAtMs)) throw new RangeError('Unsafe fixture clock');
  if (!generation || generation === state?.generation) throw new Error('Expected a fresh fixture generation');
  return { state: Object.freeze({ generation, wire: candidate.wire, expiresAtMs }), result: { status: 'stored' } };
}

// Only ADD has a predicate. An impossible completion is never a confirmed
// conflict. Keep K1 cancellation, host-status precedence and uncertainty.
function complete(candidate, observation) {
  const add = operation(candidate).predicate === 'absent';
  const result = outcome({ ...observation, operation: add ? 'insertIfAbsent' : 'putExpiring' });
  if (!add && result.status === 'conflict') return { status: 'unknown', reason: 'protocol' };
  return result;
}

// A one-call trace oracle. Missing capability during provider selection rejects
// the build. A missing primitive at preparation time has sent nothing.
function dispatch(candidate, capabilities, primitives) {
  operation(candidate);
  if (!capabilities.includes(candidate.kind)) throw new Error('Unsupported capability: ' + candidate.kind);
  const send = primitives[candidate.kind];
  if (typeof send !== 'function') return refusal('configuration');
  let receipt;
  try {
    receipt = send(candidate);
  } catch {
    return { status: 'unknown', reason: 'transport' };
  }
  return complete(candidate, { ...receipt, dispatched: true });
}

// Expected ABI input for the later Wasm test, never an implementation hostcall.
function insertVector(candidate) {
  const op = operation(candidate);
  const config = Buffer.alloc(fastlyInsert.configBytes);
  config.writeUInt32LE(op.mode, fastlyInsert.modeOffset);
  config.writeUInt32LE(candidate.ttl, fastlyInsert.secondsOffset);
  return { config, mask: fastlyInsert.secondsMask };
}

module.exports = { admit, accept, complete, dispatch, reclaim, insertVector };
