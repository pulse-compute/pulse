'use strict';

// Shared host contract. Provider preparation must not send a storage operation;
// the returned primitive is the conservative dispatch boundary (including throws).
const { cloneKvValue, normalizeKvNamespace } = require('./bindings.js');
const { PulseRuntimeContractError } = require('./errors.js');
// Historical host export name: all bounded KV operations share this lifecycle.
const KV_CONDITIONAL_KINDS = Object.freeze(['kv.getVersioned', 'kv.insertIfAbsent', 'kv.insertIfAbsentExpiring', 'kv.putExpiring', 'kv.compareAndSwap', 'kv.delete', 'kv.list']);
const KV_CONDITIONAL_LIMITS = Object.freeze({ namespaceBytes: 256, keyBytes: 1024, generationBytes: 256,
  valueBytes: 65536, wireBytes: 65560, depth: 64, entries: 10000, envelopeBytes: 262144, timeoutMs: 10000,
  listLimit: 100, cursorBytes: 8192 });
const readReasons = new Set(['invalid-key', 'configuration', 'not-authorized', 'throttled', 'unavailable', 'transport', 'timeout', 'protocol', 'too-large', 'invalid-value']);
const writeReasons = new Set([...readReasons, 'invalid-generation', 'rejected']);
const expiryReasons = new Set([...writeReasons, 'invalid-options', 'invalid-ttl']);
const isExpiring = effect => effect.kind === 'kv.insertIfAbsentExpiring' || effect.kind === 'kv.putExpiring';
const writeReasonsFor = effect => isExpiring(effect) ? expiryReasons : writeReasons;
const unknownReasons = new Set(['transport', 'timeout', 'unavailable', 'protocol']);
const encoder = new TextEncoder();
const admissions = new WeakSet();
// Descriptor copies retain the original admission/deadline. Symbols never enter
// the serialized effect envelope; only admissions minted by this owner are trusted.
const admissionSymbol = Symbol('pulse.conditional-kv-admission');
const isConditionalKv = (kind) => KV_CONDITIONAL_KINDS.includes(kind);
const isRead = (effect) => effect.kind === 'kv.getVersioned' || effect.kind === 'kv.list';
const reasonsFor = (effect) => effect.kind === 'kv.list' ? new Set([...readReasons, 'invalid-options', 'invalid-cursor']) : readReasons;
const frozen = (value) => Object.freeze(value);
function fail(reason) { const error = new Error('Pulse conditional KV boundary rejected data.'); error.kvReason = reason; throw error; }
function byteLength(value) { return encoder.encode(value).byteLength; }
function kvClock(options = {}) { return options.kvClock || { now: () => performance.now(), setTimeout, clearTimeout }; }
function boundedLimits(options = {}) {
  const limit = (name, max) => options[name] === undefined ? max : Math.min(max, options[name]);
  return { maxKvValueBytes: limit('maxKvValueBytes', 65536), maxKvValueDepth: limit('maxKvValueDepth', 64), maxKvValueEntries: limit('maxKvValueEntries', 10000) };
}
function normalizeKvGeneration(value) {
  if (typeof value !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(value)) fail('invalid-generation');
  return value;
}
function normalizeConditionalKvKey(value, options = {}) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024 || byteLength(value) > Math.min(1024, options.maxKvKeyBytes ?? 1024)
    || /[\u0000-\u001f\u007f-\u009f]/u.test(value) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) fail('invalid-key');
  return value;
}
function validationReason(error) {
  if (error && error.kvReason) return error.kvReason;
  return /TOO_LARGE|DEPTH_EXCEEDED|ENTRIES_EXCEEDED/.test(error && error.code || '') ? 'too-large' : 'invalid-value';
}
function boundedText(value, max, reason, allowEmpty = false) {
  if (typeof value !== 'string' || (!allowEmpty && !value.length) || value.length > max || byteLength(value) > max
    || /[\u0000-\u001f\u007f-\u009f]/u.test(value) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) fail(reason);
  return value;
}
function normalizeExpiryOptions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![null, Object.prototype].includes(Object.getPrototypeOf(value))
    || Reflect.ownKeys(value).length !== 1) fail('invalid-options');
  const field = Object.getOwnPropertyDescriptor(value, 'ttl');
  if (!field?.enumerable || !Object.hasOwn(field, 'value')) fail('invalid-options');
  const ttl = field.value;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > 0xffffffff) fail('invalid-ttl');
  return frozen({ ttl });
}
function normalizeListOptions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('invalid-options');
  const keys = Reflect.ownKeys(value);
  if (!keys.includes('limit') || keys.some(key => !['limit', 'prefix', 'cursor'].includes(key))
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('invalid-options');
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) fail('invalid-options');
  }
  if (!Number.isInteger(value.limit) || value.limit < 1 || value.limit > KV_CONDITIONAL_LIMITS.listLimit) fail('invalid-options');
  return frozen({ limit: value.limit,
    ...(value.prefix === undefined ? {} : { prefix: boundedText(value.prefix, 1024, 'invalid-options', true) }),
    ...(value.cursor === undefined ? {} : { cursor: boundedText(value.cursor, KV_CONDITIONAL_LIMITS.cursorBytes, 'invalid-cursor') }) });
}
function encodeConditionalKvValue(value, options = {}) {
  let detached;
  try { detached = cloneKvValue(value, boundedLimits(options)); } catch (error) { fail(validationReason(error)); }
  const wire = encoder.encode('{"__pulseKv":1,"value":' + JSON.stringify(detached) + '}');
  if (wire.byteLength > KV_CONDITIONAL_LIMITS.wireBytes) fail('too-large');
  return wire;
}
function decodeConditionalKvValue(bytes, options = {}) {
  if (!(bytes instanceof Uint8Array)) fail('protocol');
  if (bytes.byteLength > KV_CONDITIONAL_LIMITS.wireBytes) fail('too-large');
  let text, parsed;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    parsed = JSON.parse(text);
    // JSON.parse validates syntax; this bounded scan rejects last-wins duplicate
    // members, including escaped aliases, before exposing any parsed value.
    const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g);
    let cursor = 0, entries = 0;
    function visit(depth) {
      if (depth > 65 || ++entries > 10002) fail('too-large');
      const first = tokens[cursor++];
      if (first !== '{' && first !== '[') return;
      const end = first === '{' ? '}' : ']', names = new Set();
      if (tokens[cursor] === end) { cursor++; return; }
      while (true) {
        if (first === '{') {
          const name = JSON.parse(tokens[cursor++]);
          if (names.has(name)) fail('protocol'); names.add(name);
          if (tokens[cursor++] !== ':') fail('protocol');
        }
        visit(depth + 1);
        const separator = tokens[cursor++];
        if (separator === end) return;
        if (separator !== ',') fail('protocol');
      }
    }
    visit(0);
    if (cursor !== tokens.length || !parsed || Array.isArray(parsed) || parsed.__pulseKv !== 1
      || Object.keys(parsed).sort().join(',') !== '__pulseKv,value') fail('protocol');
  } catch (error) { fail(error.kvReason || 'protocol'); }
  try { return cloneKvValue(parsed.value, boundedLimits(options)); } catch (error) { fail(validationReason(error)); }
}
function kvFailure(effect, reason, dispatched = false) {
  return frozen(isRead(effect) ? { status: 'failed', reason: reasonsFor(effect).has(reason) ? reason : 'protocol' }
    : { status: dispatched ? 'unknown' : effect.kind === 'kv.delete' ? 'not-deleted' : 'not-stored', reason: (dispatched ? unknownReasons : writeReasonsFor(effect)).has(reason) ? reason : 'protocol' });
}
function admitConditionalKv(input, options = {}) {
  if (admissions.has(input)) return input;
  if (input && admissions.has(input[admissionSymbol])) return input[admissionSymbol];
  const clock = kvClock(options);
  const deadline = Math.min(clock.now() + KV_CONDITIONAL_LIMITS.timeoutMs, options.deadlineMonotonicMs ?? Infinity);
  const result = { kind: input.kind, deadline };
  try {
    try { result.namespace = normalizeKvNamespace(input.namespace ?? input.store, { maxKvNamespaceBytes: Math.min(256, options.maxKvNamespaceBytes ?? 256) }); }
    catch (_) { fail('configuration'); }
    if (input.kind === 'kv.list') result.options = normalizeListOptions(input.options);
    else result.key = normalizeConditionalKvKey(input.key, options);
    if (input.kind === 'kv.compareAndSwap') result.generation = normalizeKvGeneration(input.generation);
    if (isExpiring(input)) result.options = normalizeExpiryOptions(input.options);
    if (isExpiring(input) || input.kind === 'kv.insertIfAbsent' || input.kind === 'kv.compareAndSwap') result.value = decodeConditionalKvValue(encodeConditionalKvValue(input.value, options), options);
    if (byteLength(JSON.stringify(result)) > KV_CONDITIONAL_LIMITS.envelopeBytes) fail('too-large');
  } catch (error) { result.validationResult = kvFailure(result, validationReason(error)); }
  result[admissionSymbol] = result;
  const admitted = frozen(result); admissions.add(admitted); return admitted;
}
function exactRecord(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('protocol');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail('protocol');
  const keys = Reflect.ownKeys(value);
  if (keys.length !== fields.length || !fields.every((key) => keys.includes(key))) fail('protocol');
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) fail('protocol');
  }
}
function normalizeConditionalKvResult(effect, value, options = {}) {
  try {
    // Read status without invoking an accessor from a malformed provider result.
    const status = value && Object.getOwnPropertyDescriptor(value, 'status');
    const tag = status && status.value;
    if (effect.kind === 'kv.list' && tag === 'listed') {
      exactRecord(value, ['status', 'keys', 'cursor']);
      if (!Array.isArray(value.keys) || value.keys.length > effect.options.limit) fail('protocol');
      const descriptor = Object.getOwnPropertyDescriptors(value.keys);
      if (Reflect.ownKeys(descriptor).length !== value.keys.length + 1) fail('protocol');
      const keys = [];
      for (let i = 0; i < value.keys.length; i++) {
        const item = descriptor[i];
        if (!item || !Object.hasOwn(item, 'value') || !item.enumerable) fail('protocol');
        const key = boundedText(item.value, 1024, 'protocol');
        if (!key.startsWith(effect.options.prefix || '')) fail('protocol');
        keys.push(key);
      }
      if (new Set(keys).size !== keys.length) fail('protocol');
      const cursor = value.cursor === null ? null : boundedText(value.cursor, KV_CONDITIONAL_LIMITS.cursorBytes, 'protocol');
      if (byteLength(JSON.stringify({ keys, cursor })) > KV_CONDITIONAL_LIMITS.envelopeBytes) fail('too-large');
      return frozen({ status: 'listed', keys: frozen(keys), cursor });
    }
    if (isRead(effect)) {
      if (effect.kind !== 'kv.list' && tag === 'found') {
        exactRecord(value, ['status', 'value', 'generation']);
        const generation = normalizeKvGeneration(value.generation);
        const detached = decodeConditionalKvValue(encodeConditionalKvValue(value.value, options), options);
        return frozen({ status: 'found', value: detached, generation });
      }
      if (effect.kind !== 'kv.list' && tag === 'not-found') { exactRecord(value, ['status']); return frozen({ status: tag }); }
      exactRecord(value, ['status', 'reason']);
      if (tag !== 'failed' || !reasonsFor(effect).has(value.reason)) fail('protocol');
    } else {
      if (effect.kind === 'kv.putExpiring' && tag === 'conflict') fail('protocol');
      if ((effect.kind === 'kv.delete' ? ['deleted', 'not-found'] : ['stored', 'conflict']).includes(tag)) { exactRecord(value, ['status']); return frozen({ status: tag }); }
      exactRecord(value, ['status', 'reason']);
      if (!((tag === (effect.kind === 'kv.delete' ? 'not-deleted' : 'not-stored') && writeReasonsFor(effect).has(value.reason)) || (tag === 'unknown' && unknownReasons.has(value.reason)))) fail('protocol');
    }
    return frozen({ status: tag, reason: value.reason });
  } catch (error) { return kvFailure(effect, validationReason(error) === 'invalid-generation' ? 'protocol' : validationReason(error), !isRead(effect)); }
}
// KV-derived text (keys, generations, field names, values, prefixes, cursors) is
// registered as whole tokens when the host supports them, so it masks complete
// strings without matching inside unrelated words. A host without token support
// keeps the stricter substring registration.
function registerKvRedactions(effect, register, registerToken) {
  const add = typeof registerToken === 'function' ? registerToken : register;
  if (typeof add !== 'function') return;
  const visit = (value) => {
    if (typeof value === 'string' && value.length) add(value);
    else if (value && typeof value === 'object') for (const key of Object.keys(value)) { add(key); visit(value[key]); }
  };
  visit(effect.key); visit(effect.generation); visit(effect.value); visit(effect.options); visit(effect.keys); visit(effect.cursor);
}
function cancelled() { return new PulseRuntimeContractError('PULSE_RUNTIME_EFFECT_ABORTED', 'Pulse conditional KV execution was cancelled.'); }
async function executeConditionalKv(effect, prepare, execution = {}, options = {}) {
  const admitted = admissions.has(effect) ? effect : admitConditionalKv(effect, options);
  const clock = kvClock(options), controller = new AbortController();
  let dispatched = false, settled = false, timer, rejectCancellation, resolveTimeout;
  registerKvRedactions(admitted, execution.registerRedactionValue, execution.registerRedactionToken);
  const observe = (outcome) => {
    execution.executionObserver?.kvOutcome({ mayHaveCommitted: !isRead(admitted) && dispatched && (outcome === 'cancelled' || outcome === 'unknown') });
    if (typeof execution.onKvObservation === 'function') execution.onKvObservation(frozen({
      type: 'kv-lifecycle', kind: admitted.kind, dispatched, mayHaveCommitted: !isRead(admitted) && dispatched && (outcome === 'cancelled' || outcome === 'unknown'), outcome
    }));
  };
  const cancellation = new Promise((_, reject) => { rejectCancellation = reject; });
  const timeout = new Promise((resolve) => { resolveTimeout = resolve; });
  const abort = () => { if (!settled) { controller.abort(); rejectCancellation(cancelled()); } };
  const expire = () => { if (!settled) { controller.abort(); resolveTimeout(kvFailure(admitted, 'timeout', dispatched)); } };
  const signal = execution.signal;
  if (signal) signal.addEventListener('abort', abort, { once: true });
  try {
    if (signal && signal.aborted) throw cancelled();
    if (admitted.validationResult) return admitted.validationResult;
    if (clock.now() >= admitted.deadline) return kvFailure(admitted, 'timeout');
    timer = clock.setTimeout(expire, admitted.deadline - clock.now());
    const operationExecution = frozen({ ...execution, signal: controller.signal, deadlineMonotonicMs: admitted.deadline });
    const run = async () => {
      if (controller.signal.aborted) return kvFailure(admitted, 'timeout');
      try {
        const primitive = await prepare(admitted, operationExecution);
        if (controller.signal.aborted || clock.now() >= admitted.deadline) {
          controller.abort();
          return kvFailure(admitted, 'timeout');
        }
        if (typeof primitive !== 'function') return kvFailure(admitted, 'configuration');
        dispatched = true;
        const value = await primitive();
        if (clock.now() >= admitted.deadline) {
          controller.abort();
          return kvFailure(admitted, 'timeout', true);
        }
        const normalized = normalizeConditionalKvResult(admitted, value, options);
        if (normalized.status === 'found' || normalized.status === 'listed') registerKvRedactions(normalized, execution.registerRedactionValue, execution.registerRedactionToken);
        return normalized;
      } catch (error) {
        // An overdue timer may not have fired yet (for example after event-loop
        // contention). A rejected preparation/acknowledgement crosses the same
        // deadline fence as a successful one; retain dispatch uncertainty.
        if (clock.now() >= admitted.deadline) {
          controller.abort();
          return kvFailure(admitted, 'timeout', dispatched);
        }
        return kvFailure(admitted, dispatched ? 'transport' : error && writeReasonsFor(admitted).has(error.kvReason) ? error.kvReason : 'unavailable', dispatched);
      }
    };
    const work = Promise.resolve().then(() => execution.executionObserver
      ? execution.executionObserver.effect(admitted.kind, run) : run());
    const result = await Promise.race([work, timeout, cancellation]);
    if (signal && signal.aborted) throw cancelled();
    observe(result.status);
    return result;
  } catch (error) { if (signal && signal.aborted) observe('cancelled'); throw error; }
  finally { settled = true; if (timer !== undefined) clock.clearTimeout(timer); if (signal) signal.removeEventListener('abort', abort); }
}
module.exports = Object.freeze({ KV_CONDITIONAL_KINDS, KV_CONDITIONAL_LIMITS, isConditionalKv, normalizeKvGeneration, normalizeConditionalKvKey,
  admitConditionalKv, encodeConditionalKvValue, decodeConditionalKvValue, normalizeConditionalKvResult, executeConditionalKv, registerKvRedactions });
