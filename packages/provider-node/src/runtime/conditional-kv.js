'use strict';

const { randomUUID, randomBytes, createHmac, timingSafeEqual } = require('node:crypto');
const host = require('@pulse-compute/runtime/host');

// One explicit instance is one local authority. Reuse it across requests/targets
// to exercise shared storage. Identity/sequence injection is for deterministic
// host tests, never application input. This is not durable production storage.
function createNodeKvReference(options = {}) {
  const identity = options.kvInstanceId === undefined ? randomUUID() : options.kvInstanceId;
  if (typeof identity !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(identity)) throw new TypeError('Node KV instance identity must be bounded ASCII.');
  let sequence = options.kvGenerationStart === undefined ? 0n : BigInt(options.kvGenerationStart);
  if (sequence < 0n || sequence >= (1n << 128n)) throw new TypeError('Node KV generation sequence is out of range.');
  const stores = new Map(), records = new Map(), indexes = new Map();
  // Storage time belongs to the shared authority, independent of request budgets.
  const nowMs = options.kvNowMs ?? Date.now;
  if (typeof nowMs !== 'function') throw new TypeError('Expected an authority clock.');
  const expiring = new Set();
  let earliest = Infinity;
  const cursorSecret = randomBytes(32);
  // Legacy put accepts arbitrary JS strings. Distinct malformed surrogate keys
  // can encode to identical replacement bytes; retain an exact-key tie break.
  const compare = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) || (a < b ? -1 : a > b ? 1 : 0);
  function lowerBound(keys, key, exclusive = false) {
    let low = 0, high = keys.length;
    while (low < high) { const mid = (low + high) >>> 1, order = compare(keys[mid], key); if (order < 0 || exclusive && order === 0) low = mid + 1; else high = mid; }
    return low;
  }
  const signature = text => createHmac('sha256', cursorSecret).update(text).digest('base64url');
  function list(name, { limit, prefix = '', cursor }) {
    let after;
    if (cursor !== undefined) {
      try {
        const [payload, mac, extra] = cursor.split('.');
        const expected = signature(payload);
        if (extra !== undefined || !mac || mac.length !== expected.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) throw new Error();
        const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (decoded.n !== name || decoded.p !== prefix || typeof decoded.k !== 'string') throw new Error();
        after = decoded.k;
      } catch (_) { return { status: 'failed', reason: 'invalid-cursor' }; }
    }
    const keys = indexes.get(name), start = lowerBound(keys, after ?? prefix, after !== undefined), page = [];
    let i = start;
    for (; i < keys.length && page.length < limit && keys[i].startsWith(prefix); i++) page.push(keys[i]);
    let next = null;
    if (i < keys.length && keys[i].startsWith(prefix)) {
      const payload = Buffer.from(JSON.stringify({ n: name, p: prefix, k: page[page.length - 1] })).toString('base64url');
      next = payload + '.' + signature(payload);
    }
    return { status: 'listed', keys: page, cursor: next };
  }
  const hooks = options.kvHooks || {};
  function nextGeneration() {
    if (sequence >= (1n << 128n) - 1n) throw new Error('Node KV generation space exhausted.');
    sequence += 1n;
    return `node-kv-v1:${identity}:${sequence.toString(16).padStart(32, '0')}`;
  }
  function namespace(name) {
    host.normalizeKvNamespace(name, options);
    if (!stores.has(name)) { stores.set(name, new Map()); records.set(name, new Map()); indexes.set(name, []); }
    return { values: stores.get(name), entries: records.get(name) };
  }
  // Reclaim across all views on the first operation at or beyond a deadline.
  // Only live expiring entries are retained. Batch index removal for equal TTLs.
  function observeTime() {
    const now = nowMs();
    if (!Number.isSafeInteger(now)) throw new RangeError('Invalid Node KV clock.');
    if (now < earliest) return now;
    earliest = Infinity;
    const changed = new Set();
    for (const entry of expiring) {
      if (entry.expiresAt > now) {
        earliest = Math.min(earliest, entry.expiresAt);
        continue;
      }
      expiring.delete(entry);
      const { name, key } = entry;
      if (records.get(name).get(key) !== entry) continue;
      records.get(name).delete(key);
      stores.get(name).delete(key);
      changed.add(name);
    }
    for (const name of changed) {
      const entries = records.get(name);
      indexes.set(name, indexes.get(name).filter(key => entries.has(key)));
    }
    return now;
  }
  function put(name, key, value, expiresAt) {
    const { entries, values } = namespace(name);
    const wire = host.encodeConditionalKvValue(value, options);
    const detached = host.decodeConditionalKvValue(wire, options);
    const generation = nextGeneration();
    if (!entries.has(key)) { const keys = indexes.get(name); keys.splice(lowerBound(keys, key), 0, key); }
    expiring.delete(entries.get(key));
    const entry = { wire, generation };
    if (expiresAt !== undefined) {
      Object.assign(entry, { name, key, expiresAt });
      expiring.add(entry);
      earliest = Math.min(earliest, expiresAt);
    }
    entries.set(key, entry);
    values.set(key, detached);
  }
  // Reject accessors instead of executing configuration as ambient code.
  function entries(input) {
    if (input === undefined || input === null) return [];
    if (typeof input !== 'object' || Array.isArray(input) || ![null, Object.prototype].includes(Object.getPrototypeOf(input))) throw new TypeError('Node KV seed must be a data record.');
    return Reflect.ownKeys(input).map((key) => {
      const d = Object.getOwnPropertyDescriptor(input, key);
      if (typeof key !== 'string' || !d.enumerable || !Object.prototype.hasOwnProperty.call(d, 'value')) throw new TypeError('Node KV seed must contain data properties.');
      return [key, d.value];
    });
  }
  for (const [name, values] of entries(options.kv)) for (const [key, value] of entries(values)) {
    host.normalizeKvKey(key, options); put(name, key, value);
  }
  function apply(effect) {
    const now = observeTime();
    const { entries, values } = namespace(effect.namespace);
    if (effect.kind === 'kv.list') return list(effect.namespace, effect.options);
    const current = entries.get(effect.key);
    if (effect.kind === 'kv.delete') {
      if (!current) return { status: 'not-found' };
      expiring.delete(current);
      entries.delete(effect.key); values.delete(effect.key);
      const keys = indexes.get(effect.namespace); keys.splice(lowerBound(keys, effect.key), 1);
      return { status: 'deleted' };
    }
    if (effect.kind === 'kv.getVersioned') return current
      ? Object.freeze({ status: 'found', generation: current.generation, value: host.decodeConditionalKvValue(current.wire, options) })
      : Object.freeze({ status: 'not-found' });
    if (effect.kind === 'kv.compareAndSwap' && !new RegExp(`^node-kv-v1:${identity}:[0-9a-f]{32}$`).test(effect.generation)) {
      return Object.freeze({ status: 'not-stored', reason: 'invalid-generation' });
    }
    // No await, callback, or provider GET/PUT between predicate and mutation.
    const add = effect.kind === 'kv.insertIfAbsent' || effect.kind === 'kv.insertIfAbsentExpiring';
    const cas = effect.kind === 'kv.compareAndSwap';
    if (!add && !cas && effect.kind !== 'kv.putExpiring') throw new TypeError('Unsupported Node KV operation.');
    if ((add && current) || (cas && current?.generation !== effect.generation)) return Object.freeze({ status: 'conflict' });
    let expiresAt;
    if (effect.kind === 'kv.insertIfAbsentExpiring' || effect.kind === 'kv.putExpiring') {
      expiresAt = now + effect.options.ttl * 1000;
      if (!Number.isSafeInteger(expiresAt)) return Object.freeze({ status: 'not-stored', reason: 'configuration' });
    }
    put(effect.namespace, effect.key, effect.value, expiresAt);
    return Object.freeze({ status: 'stored' });
  }
  async function prepareConditionalKv(effect, execution = {}) {
    if (hooks.prepare) await hooks.prepare(effect, execution);
    return async () => {
      if (hooks.dispatch) await hooks.dispatch(effect, execution);
      if (execution.signal && execution.signal.aborted) throw new Error('Node KV operation stopped before acceptance.');
      const result = apply(effect);
      if (result.status === 'found' && hooks.read) return hooks.read(result, effect, execution);
      if ((result.status === 'stored' || result.status === 'deleted') && hooks.afterCommit) await hooks.afterCommit(effect, execution);
      return result;
    };
  }
  return Object.freeze({
    version: 'pulse.node-kv-reference.v1',
    prepareConditionalKv,
    // Historical Assets reads use this semantic view, never the generation table.
    legacyStores() { observeTime(); return stores; },
    kv(name, bindingExecution) {
      const { values } = namespace(name);
      const conditional = (operation, key, generation, value, expiry) => {
        const admitted = host.admitConditionalKv({ kind: `kv.${operation}`, namespace: name, key, generation, value, options: expiry }, options);
        return host.executeConditionalKv(admitted, prepareConditionalKv, {}, options);
      };
      return Object.freeze({
        list(listOptions) { return host.executeConditionalKv(host.admitConditionalKv({ kind: 'kv.list', namespace: name, options: listOptions }, options), prepareConditionalKv, {}, options); },
        delete(key) { return conditional('delete', key); },
        get(key) { host.normalizeKvKey(key, options); observeTime(); return host.cloneKvValue(values.get(key), { ...options, allowUndefined: true }); },
        put(key, value) { host.normalizeKvKey(key, options); observeTime(); put(name, key, value); return true; },
        getVersioned(key) { return conditional('getVersioned', key); },
        // The compatibility host adapter passes execution as a trailing argument
        // and uses the distinct expiring primitive. Direct callers use the overload.
        insertIfAbsent(key, value, ...args) {
          return bindingExecution || !args.length ? conditional('insertIfAbsent', key, undefined, value)
            : conditional('insertIfAbsentExpiring', key, undefined, value, args.length === 1 ? args[0] : undefined);
        },
        insertIfAbsentExpiring(key, value, expiry) { return conditional('insertIfAbsentExpiring', key, undefined, value, expiry); },
        putExpiring(key, value, expiry, ...extra) {
          return conditional('putExpiring', key, undefined, value, bindingExecution || !extra.length ? expiry : undefined);
        },
        compareAndSwap(key, generation, value) { return conditional('compareAndSwap', key, generation, value); }
      });
    }
  });
}
module.exports = Object.freeze({ createNodeKvReference });
