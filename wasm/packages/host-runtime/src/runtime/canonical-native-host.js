'use strict';
const portableKv = require('@pulse-compute/runtime/host');
const { createEffectInvocations, normalizeMaxEffects } = require('./effect-invocations.js');
const { createNativeExecutionLifecycle } = require('./native-execution-lifecycle.js');
const { NativeValueBudget } = require('./native-value-budget.js');

const crypto = require('node:crypto');
const {
  createNativeGuestSourceCryptoVerifier
} = require('./native-crypto-verifier.js');

function loadRuntimeContract() {
  try { return require('@pulse-compute/wasm-contracts/handler/canonical-native-runtime'); }
  catch (error) {
    if (error && ['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) return require('../../../contracts/src/handler/canonical-native-runtime.js');
    throw error;
  }
}

function loadCanonicalRuntime() {
  try { return require('@pulse-compute/wasm-host-runtime/runtime/canonical-api-runtime'); }
  catch (error) {
    if (error && ['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) return require('./canonical-api-runtime.js');
    throw error;
  }
}

function loadSchemaCodecTools() {
  try { return require('@pulse-compute/wasm-schema-json/compiler/canonical-schema-codecs'); }
  catch (error) {
    if (error && ['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) {
      return require('../../../schema-json/src/compiler/canonical-schema-codecs.js');
    }
    throw error;
  }
}

function loadEventContract() {
  try { return require('@pulse-compute/wasm-contracts/events'); }
  catch (error) {
    if (error && ['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) return require('../../../contracts/src/events/contracts.js');
    throw error;
  }
}

const runtimeContract = loadRuntimeContract();
const canonicalRuntime = loadCanonicalRuntime();
const schemaCodecTools = loadSchemaCodecTools();
const eventContract = loadEventContract();
let executionSequence = 0;

class CanonicalNativeHostError extends Error {
  constructor(message, code = 'PULSE_CANONICAL_NATIVE_HOST_FAILED', detail = {}) {
    super(message);
    this.name = 'CanonicalNativeHostError';
    this.code = code;
    this.detail = Object.freeze({ ...detail });
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function staticDecoderArgument(expression, effect) {
  if (expression && expression.kind === 'literal' && ['string', 'number', 'boolean'].includes(typeof expression.value)) return expression.value;
  if (expression && expression.kind === 'literal' && expression.value === null) return null;
  throw new CanonicalNativeHostError(
    'Native decoder arguments must be canonical literal values.',
    'PULSE_CANONICAL_NATIVE_DECODER_ARGUMENT_UNSUPPORTED',
    { effectId: effect && effect.id, expression }
  );
}

function normalizeProviderAdapter(input) {
  if (!input || typeof input !== 'object') {
    return Object.freeze({
      id: 'unconfigured',
      prepareConditionalKv() { return undefined; },
      version: 'pulse.canonical-native-unconfigured-provider.v1',
      async dispatchEffect(effect) {
        throw new CanonicalNativeHostError(`No provider adapter is configured for native effect ${effect.kind}.`, 'PULSE_PROVIDER_CAPABILITY_MISSING', { effectId: effect.id, kind: effect.kind });
      },
      resultMetadata() { return undefined; },
      disposeExecution() {}
    });
  }
  const id = String(input.id || input.name || '').trim();
  if (!id) throw new TypeError('Canonical native provider adapter requires an id.');
  const dispatchEffect = typeof input.dispatchEffect === 'function'
    ? input.dispatchEffect.bind(input)
    : (typeof input.dispatchFetch === 'function'
      ? (effect, context) => {
        if (effect.kind !== 'fetch') throw new CanonicalNativeHostError(`Provider ${id} does not implement ${effect.kind}.`, 'PULSE_PROVIDER_CAPABILITY_MISSING', { provider: id, effectId: effect.id, kind: effect.kind });
        return input.dispatchFetch(effect, context);
      }
      : undefined);
  if (!dispatchEffect) throw new TypeError(`Canonical native provider ${id} must implement dispatchEffect() or dispatchFetch().`);
  return Object.freeze({
    id,
    version: String(input.version || `pulse.canonical-native-${id}-provider.v1`),
    dispatchEffect,
    prepareConditionalKv: typeof input.prepareConditionalKv === 'function' ? input.prepareConditionalKv.bind(input) : undefined,
    resultMetadata: typeof input.resultMetadata === 'function' ? input.resultMetadata.bind(input) : () => undefined,
    disposeExecution: typeof input.disposeExecution === 'function' ? input.disposeExecution.bind(input) : () => undefined
  });
}

function createSchemaCodecs(registryInput = {}) {
  return schemaCodecTools.createCanonicalSchemaCodecs(registryInput);
}

class ValueHeap {
  constructor(budget) {
    this.budget = budget;
    this.values = new Map();
    this.next = 1;
    // Immutable scalars have value semantics. Reuse common handles rather than
    // retaining a new boxed value for every literal/property read in a loop.
    // Bound the index itself and rotate its oldest mapping as the working set
    // changes. Eviction never releases a handle or refunds its cumulative charge.
    this.scalars = budget ? new Map() : undefined;
    this.identities = budget ? new WeakMap() : undefined;
    this.identityCount = 0;
    this.negativeZero = Symbol('negative-zero');
  }
  put(value) {
    this.budget?.charge(0, 0); // Cached reads cannot recover a latched failure.
    const type = typeof value;
    const scalar = value === null || type === 'undefined' || type === 'boolean' || type === 'number' || type === 'string';
    const object = value !== null && type === 'object';
    if (object && this.identities?.has(value)) return this.identities.get(value);
    const key = Object.is(value, -0) ? this.negativeZero : value;
    if (scalar && this.scalars?.has(key)) return this.scalars.get(key);
    const cache = scalar && this.scalars;
    const cacheIdentity = object && this.identities && this.identityCount < 8192;
    // Charge index growth once. Replacing a scalar mapping reuses its bounded
    // capacity; every new value handle below remains cumulatively charged.
    if ((cache && this.scalars.size < 8192) || cacheIdentity) this.budget.charge(1, this.budget.policy.edgeBytes * 2);
    this.budget?.retain(value);
    const handle = this.next++;
    this.values.set(handle, value);
    if (cache) {
      if (this.scalars.size === 8192) this.scalars.delete(this.scalars.keys().next().value);
      this.scalars.set(key, handle);
    }
    if (cacheIdentity) { this.identities.set(value, handle); this.identityCount++; }
    return handle;
  }
  has(handle) { return this.values.has(Number(handle)); }
  get(handle) {
    const key = Number(handle);
    if (!this.values.has(key)) throw new CanonicalNativeHostError(`Unknown native value handle ${key}.`, 'PULSE_CANONICAL_NATIVE_VALUE_HANDLE_INVALID', { handle: key });
    return this.values.get(key);
  }
  size() { return this.values.size; }
}

function binary(operator, left, right) {
  switch (operator) {
    case '===': return left === right;
    case '!==': return left !== right;
    case '==': return left == right; // intentional canonical JavaScript compatibility
    case '!=': return left != right; // intentional canonical JavaScript compatibility
    case '<': return left < right;
    case '<=': return left <= right;
    case '>': return left > right;
    case '>=': return left >= right;
    case '+': return left + right;
    case '-': return left - right;
    case '*': return left * right;
    case '/': return left / right;
    case '%': return left % right;
    case '**': return left ** right;
    case '&&': return left && right;
    case '||': return left || right;
    case '??': return left ?? right;
    case '&': return left & right;
    case '|': return left | right;
    case '^': return left ^ right;
    case '<<': return left << right;
    case '>>': return left >> right;
    case '>>>': return left >>> right;
    case 'in': return left in right;
    default: throw new CanonicalNativeHostError(`Unsupported native binary operator ${String(operator)}.`, 'PULSE_CANONICAL_NATIVE_OPERATOR_UNSUPPORTED', { operator });
  }
}

function unary(operator, value) {
  switch (operator) {
    case '!': return !value;
    case '+': return +value;
    case '-': return -value;
    case '~': return ~value;
    case 'typeof': return typeof value;
    case 'void': return undefined;
    default: throw new CanonicalNativeHostError(`Unsupported native unary operator ${String(operator)}.`, 'PULSE_CANONICAL_NATIVE_OPERATOR_UNSUPPORTED', { operator });
  }
}

function normalizeHeaders(headers) {
  return canonicalRuntime.normalizeHeaders(headers || []);
}

function routerSegments(input) {
  const text = String(input || '/');
  if (text === '/') return [];
  return text.replace(/^\/+|\/+$/g, '').split('/');
}

function routerMatch(pathValue, patternValue) {
  const actual = routerSegments(pathValue);
  const expected = routerSegments(patternValue);
  const wildcard = expected.length > 0 && expected[expected.length - 1] === '*';
  if ((!wildcard && actual.length !== expected.length) || (wildcard && actual.length < expected.length - 1)) return false;
  const limit = wildcard ? expected.length - 1 : expected.length;
  for (let index = 0; index < limit; index += 1) {
    const part = expected[index];
    if (part.startsWith(':')) { if (!actual[index]) return false; continue; }
    if (actual[index] !== part) return false;
  }
  return true;
}

function routerParam(pathValue, patternValue, nameValue) {
  const actual = routerSegments(pathValue);
  const expected = routerSegments(patternValue);
  const target = `:${String(nameValue)}`;
  for (let index = 0; index < expected.length; index += 1) if (expected[index] === target) return actual[index];
  return undefined;
}

function kvStoreName(value) {
  if (value && typeof value === 'object' && value.kind === 'kv-namespace' && value.name !== undefined) return String(value.name);
  return value;
}

function literalPlanEffectInput(planEffect, name) {
  const input = (planEffect.inputs || []).find((entry) => entry && entry.name === name);
  const value = input && input.value;
  return value && value.kind === 'literal' ? value.value : undefined;
}

function nativeFetchResponseContract(planEffect, payload = {}) {
  const explicitMode = payload.responseMode === undefined
    ? literalPlanEffectInput(planEffect, 'responseMode')
    : payload.responseMode;
  const decoder = planEffect.decoder || (planEffect.result && planEffect.result.decoder && planEffect.result.decoder.kind);
  const responseMode = explicitMode === undefined
    ? (decoder ? 'structured' : planEffect.result && planEffect.result.valueKind === 'opaque-response' ? 'opaque' : 'auto')
    : String(explicitMode);
  const explicitProjection = payload.projection === undefined
    ? literalPlanEffectInput(planEffect, 'projection')
    : payload.projection;
  const projection = explicitProjection === undefined
    ? (decoder || (responseMode === 'structured' ? 'text' : 'response'))
    : String(explicitProjection);
  return Object.freeze({ responseMode, projection });
}

function nativeEffect(planEffect, payload) {
  const base = {
    id: String(planEffect.id),
    kind: String(planEffect.kind),
    resource: planEffect.resource,
    source: planEffect.source
  };
  if (planEffect.kind === 'output.start' || planEffect.kind === 'output.write') return { ...base, argument0: payload.argument0 };
  if (planEffect.kind === 'time.now') return { ...base, providerKind: 'time', operation: 'now', capability: 'time.wall-clock' };
  if (planEffect.kind === 'fetch') {
    const response = nativeFetchResponseContract(planEffect, payload);
    return { ...base, url: payload.url, init: payload.init, ...response, fetchErrors: planEffect.fetchErrors, fetchTiming: planEffect.fetchTiming };
  }
  if (planEffect.kind === 'config.get' || planEffect.kind === 'secret.get') return { ...base, name: payload.name };
  if (planEffect.kind === 'kv.get' || planEffect.kind === 'kv.put') return { ...base, store: kvStoreName(payload.store), key: payload.key, value: planEffect.kind === 'kv.put' ? payload.value : undefined };
  if (portableKv.isConditionalKv(planEffect.kind)) return { ...base, store: kvStoreName(payload.store), key: payload.key, value: payload.value, generation: payload.generation, options: payload.options };
  if (planEffect.kind === 'event.emit') {
    return {
      ...base,
      providerKind: 'event',
      operation: 'emit',
      capability: 'event.emit',
      type: payload.type,
      emission: payload.emission
    };
  }
  if (planEffect.package && planEffect.contractId && planEffect.operation) {
    const staticPayload = payload && payload.payload && typeof payload.payload === 'object'
      ? payload.payload
      : {};
    const invocation = payload && payload.invocation && typeof payload.invocation === 'object'
      ? payload.invocation
      : {};
    return {
      ...base,
      package: String(planEffect.package),
      contractId: String(planEffect.contractId),
      providerKind: String(planEffect.providerKind || 'package'),
      operation: String(planEffect.operation),
      capability: String(planEffect.capability || planEffect.kind),
      result: String(planEffect.declaredResult || (planEffect.result && planEffect.result.valueKind) || 'value'),
      payload: { ...staticPayload, ...invocation }
    };
  }
  return { ...base, ...payload };
}

function decodeAssemblyScriptString(memory, pointer, length) {
  if (!(memory instanceof WebAssembly.Memory)) throw new CanonicalNativeHostError('AssemblyScript string decode requires WebAssembly memory.', 'PULSE_CANONICAL_NATIVE_MEMORY_MISSING');
  const ptr = Number(pointer);
  const size = Number(length);
  if (!Number.isSafeInteger(ptr) || ptr < 0 || (ptr & 1) !== 0 || !Number.isSafeInteger(size) || size < 0) {
    throw new CanonicalNativeHostError('AssemblyScript string pointer or length is invalid.', 'PULSE_CANONICAL_NATIVE_STRING_BOUNDS', { pointer, length });
  }
  if (size === 0) return '';
  const byteLength = size * 2;
  if (!Number.isSafeInteger(byteLength) || ptr + byteLength > memory.buffer.byteLength) {
    throw new CanonicalNativeHostError('AssemblyScript string exceeds module memory.', 'PULSE_CANONICAL_NATIVE_STRING_BOUNDS', { pointer: ptr, length: size, memoryBytes: memory.buffer.byteLength });
  }
  const view = new Uint16Array(memory.buffer, ptr, size);
  let output = '';
  const chunk = 8192;
  for (let index = 0; index < view.length; index += chunk) output += String.fromCharCode(...view.subarray(index, Math.min(view.length, index + chunk)));
  return output;
}

function decodeManagedAssemblyScriptString(memory, pointer) {
  const ptr = Number(pointer);
  if (!Number.isSafeInteger(ptr) || ptr < 4 || ptr > memory.buffer.byteLength) {
    throw new CanonicalNativeHostError('AssemblyScript managed string pointer is invalid.', 'PULSE_CANONICAL_NATIVE_STRING_BOUNDS', {
      pointer,
      memoryBytes: memory.buffer.byteLength
    });
  }
  const byteLength = new DataView(memory.buffer).getUint32(ptr - 4, true);
  if ((byteLength & 1) !== 0) {
    throw new CanonicalNativeHostError('AssemblyScript managed string byte length is invalid.', 'PULSE_CANONICAL_NATIVE_STRING_BOUNDS', {
      pointer: ptr,
      byteLength
    });
  }
  return decodeAssemblyScriptString(memory, ptr, byteLength >>> 1);
}

function decodePlanHash(instance) {
  const pointer = instance.exports.pulse_plan_hash_ptr();
  const length = instance.exports.pulse_plan_hash_length();
  return decodeAssemblyScriptString(instance.exports.memory, pointer, length);
}

function validateNativeModule(module, plan) {
  const imports = WebAssembly.Module.imports(module);
  const exports = WebAssembly.Module.exports(module);
  const unsupportedModules = [...new Set(imports.map((entry) => entry.module).filter((name) => !['pulse_host', 'env'].includes(name)))];
  if (unsupportedModules.length > 0) {
    throw new CanonicalNativeHostError('Native module imports an unsupported module.', 'PULSE_CANONICAL_NATIVE_ABI_IMPORT_MISMATCH', { unsupportedModules, imports });
  }
  const allowedPulseImports = new Set(runtimeContract.CANONICAL_NATIVE_IMPORT_NAMES);
  const pulseImports = imports.filter((entry) => entry.module === 'pulse_host').map((entry) => entry.name).sort();
  const unexpectedPulseImports = pulseImports.filter((name) => !allowedPulseImports.has(name));
  if (unexpectedPulseImports.length > 0) {
    throw new CanonicalNativeHostError('Native module import surface exceeds the versioned pulse_host ABI.', 'PULSE_CANONICAL_NATIVE_ABI_IMPORT_MISMATCH', { unexpectedPulseImports, pulseImports });
  }
  const allowedEnvImports = new Set(runtimeContract.CANONICAL_NATIVE_ALLOWED_ENV_IMPORTS);
  const unexpectedEnvImports = imports.filter((entry) => entry.module === 'env' && !allowedEnvImports.has(entry.name));
  if (unexpectedEnvImports.length > 0) {
    throw new CanonicalNativeHostError('Native module imports an unsupported AssemblyScript environment function.', 'PULSE_CANONICAL_NATIVE_ABI_IMPORT_MISMATCH', { unexpectedEnvImports });
  }
  const exportNames = new Set(exports.map((entry) => entry.name));
  const missing = runtimeContract.CANONICAL_NATIVE_EXPORT_NAMES.filter((name) => !exportNames.has(name));
  if (missing.length > 0) throw new CanonicalNativeHostError('Native module is missing required ABI exports.', 'PULSE_CANONICAL_NATIVE_ABI_EXPORT_MISMATCH', { missing });
  if (!plan || typeof plan !== 'object' || !plan.planHash) throw new TypeError('Native module execution requires its canonical native plan.');
  if (plan.packages?.application?.terminalFailure === 'package-http-v1' && !exports.some(entry => entry.name === 'pulse_package_http_failure' && entry.kind === 'function')) {
    throw new CanonicalNativeHostError('Package HTTP completion export is missing.', 'PULSE_CANONICAL_NATIVE_ABI_EXPORT_MISMATCH');
  }
  if (plan.packages?.application?.effectFailure === 'package-completion' && !exports.some(entry => entry.name === 'pulse_package_set_effect_failure' && entry.kind === 'function')) {
    throw new CanonicalNativeHostError('Native package application is missing its effect failure ABI.', 'PULSE_CANONICAL_NATIVE_ABI_EXPORT_MISMATCH');
  }
  const eventReachable = Boolean(plan.events && plan.events.catalog && plan.events.catalog.events.length > 0);
  const eventExportNames = eventContract.EVENT_NATIVE_ABI_EXTENSION.exports.map((entry) => entry.name);
  const presentEventExports = eventExportNames.filter((name) => exportNames.has(name));
  if (eventReachable && presentEventExports.length !== eventExportNames.length) {
    throw new CanonicalNativeHostError('Event-reachable Native module is missing its conditional event ABI.', 'PULSE_CANONICAL_NATIVE_EVENT_ABI_MISMATCH', {
      missing: eventExportNames.filter((name) => !exportNames.has(name))
    });
  }
  if (!eventReachable && presentEventExports.length > 0) {
    throw new CanonicalNativeHostError('HTTP-only Native module unexpectedly exposes the conditional event ABI.', 'PULSE_CANONICAL_NATIVE_EVENT_ABI_MISMATCH', { present: presentEventExports });
  }
  return Object.freeze({ imports, exports });
}

function instantiateCanonicalNativeModule(compiled, options = {}) {
  const plan = options.plan || compiled && compiled.plan;
  const wasm = Buffer.isBuffer(compiled) ? compiled : compiled && compiled.wasm;
  if (!Buffer.isBuffer(wasm)) throw new TypeError('instantiateCanonicalNativeModule requires compiled Wasm bytes.');
  // Module construction validates these invocation-owned bytes. Do not repeat
  // that pass or cache mutable caller input across invocations.
  let module;
  try { module = new WebAssembly.Module(wasm); }
  catch (error) {
    if (!(error instanceof WebAssembly.CompileError)) throw error;
    throw new CanonicalNativeHostError('Canonical native Wasm validation failed.', 'PULSE_CANONICAL_NATIVE_WASM_INVALID');
  }
  const moduleShape = validateNativeModule(module, plan);
  const adapter = normalizeProviderAdapter(options.providerAdapter || options.provider);
  const executionPlane = options.executionPlane === 'event' ? 'event' : 'http';
  const lifecycle = createNativeExecutionLifecycle(options.lifecycleServices);
  const createMemoryBudget = () => (plan.callables?.length || runtimeContract.hasBoundedReadLoop(plan) || plan.capabilities.includes('response.output') || plan.capabilities.includes('request.body.transform'))
    ? new NativeValueBudget(runtimeContract.CANONICAL_NATIVE_READ_LOOP_MEMORY, closeAfterFailure) : undefined;
  let memoryBudget = createMemoryBudget();
  let heap = new ValueHeap(memoryBudget);
  const pending = [];
  // Retain the admitted arguments until settlement, including for hosts that
  // take pending tickets and prepare their results manually.
  const kvAdmissions = new Map();
  const createInvocations = () => createEffectInvocations(() => {
    options.requestBudget?.check();
    if (options.signal?.aborted) throw nativeRequestCancelled(options.signal);
  });
  let invocations = createInvocations();
  let eventResult;
  let invocationState = 'ready';
  let running = false;
  let entering = false;
  let closing = false;
  function retire() {
    if (closing || invocations.closed) return;
    closing = true;
    try {
      try { lifecycle?.observe('invocation.close'); }
      finally {
        // Even a failed service cannot preserve delivery authority or queues.
        invocations.close();
        pending.length = 0;
        kvAdmissions.clear();
      }
      lifecycle?.observe('invocation.closed');
    } finally { closing = false; }
  }
  function close() {
    eventResult = undefined;
    invocationState = 'closed';
    options.signal?.removeEventListener('abort', onAbort);
    retire();
  }
  function closeAfterFailure() { try { close(); } catch (_) { /* Preserve the primary execution failure. */ } }
  function onAbort() { closeAfterFailure(); }
  function run(operation) {
    if (running) throw new CanonicalNativeHostError('Native invocation is already executing.', 'PULSE_CANONICAL_NATIVE_INVOCATION_ACTIVE');
    try {
      if (closing) throw new CanonicalNativeHostError('Native invocation is closing.', 'PULSE_EFFECT_INVOCATION_INVALID');
      invocations.assertOpen();
      running = true;
      invocationState = 'active';
      const status = operation();
      invocations.assertOpen(); // Cancellation during a host callback is terminal.
      if (status === runtimeContract.CANONICAL_NATIVE_RUN_STATUS.COMPLETE || status === runtimeContract.CANONICAL_NATIVE_RUN_STATUS.FAILED) {
        const completedResult = status === runtimeContract.CANONICAL_NATIVE_RUN_STATUS.COMPLETE && executionPlane === 'event'
          ? validateEventResult() : undefined;
        lifecycle?.observe('invocation.end');
        invocations.assertOpen();
        if (status === runtimeContract.CANONICAL_NATIVE_RUN_STATUS.COMPLETE && executionPlane === 'event') {
          if (invocations.pendingCount || pending.length || instance.exports.pulse_pending_count()) {
            throw new CanonicalNativeHostError('Native completion has outstanding effects.', 'PULSE_CANONICAL_NATIVE_PENDING_MISMATCH');
          }
          retire();
          if (invocationState !== 'closed') {
            eventResult = completedResult;
            invocationState = 'completed';
          }
        } else {
          close();
        }
      }
      return status;
    } catch (error) { closeAfterFailure(); throw error; }
    finally { running = false; }
  }
  const trace = [];
  if (memoryBudget) Object.defineProperty(trace, 'push', { value(...entries) {
    for (const entry of entries) memoryBudget.retain(entry);
    return Array.prototype.push.apply(this, entries);
  } });
  const sensitiveValues = new Set();
  const configuredSecrets = options.secrets && typeof options.secrets === 'object' ? options.secrets : {};
  for (const value of Object.values(configuredSecrets)) if (typeof value === 'string' && value.length > 0) sensitiveValues.add(value);
  for (const value of Array.isArray(options.redactionValues) ? options.redactionValues : []) {
    if (typeof value === 'string' && value.length > 0) sensitiveValues.add(value);
  }
  const initialSensitiveValues = [...sensitiveValues];
  let instance;
  const preflightSchemaCodecs = options.schemaCodecs || createSchemaCodecs(plan.schemas && plan.schemas.registry);
  const schemaIndexes = new Map((preflightSchemaCodecs.ids || []).map((id, index) => [String(id), index]));

  function nativeCodecRoundtrip(mode, schemaId, text) {
    const schemaIndex = schemaIndexes.get(String(schemaId));
    if (!Number.isInteger(schemaIndex)) {
      const failure = new Error(`Unknown compiled schema ${String(schemaId)}.`);
      failure.name = 'SchemaReferenceError';
      failure.code = 'PULSE_SCHEMA_REFERENCE';
      failure.detail = Object.freeze({ schemaId: String(schemaId), source: mode });
      throw failure;
    }
    const exports = instance && instance.exports;
    const method = mode === 'encode' ? 'pulse_schema_encode' : 'pulse_schema_decode';
    if (!exports
      || typeof exports.__new !== 'function'
      || typeof exports.__pin !== 'function'
      || typeof exports.__unpin !== 'function'
      || typeof exports.pulse_schema_string_id !== 'function'
      || typeof exports[method] !== 'function') {
      throw new CanonicalNativeHostError(
        'Native schema codec exports are unavailable.',
        'PULSE_CANONICAL_NATIVE_SCHEMA_ABI_MISSING',
        { schemaId: String(schemaId), mode, required: runtimeContract.CANONICAL_NATIVE_SCHEMA_EXPORT_NAMES }
      );
    }
    const input = String(text);
    const pointer = exports.__pin(exports.__new(input.length * 2, exports.pulse_schema_string_id()));
    try {
      if (input.length > 0) {
        const view = new Uint16Array(memory().buffer, pointer, input.length);
        for (let index = 0; index < input.length; index += 1) view[index] = input.charCodeAt(index);
      }
      const outputPointer = exports[method](schemaIndex, pointer);
      return decodeManagedAssemblyScriptString(memory(), outputPointer);
    } catch (cause) {
      if (cause && cause.code === 'PULSE_SCHEMA_REFERENCE') throw cause;
      const failure = new Error(`Native json-as ${mode} failed for schema ${String(schemaId)}.`);
      failure.name = mode === 'encode' ? 'SchemaEncodeError' : 'SchemaDecodeError';
      failure.code = mode === 'encode' ? 'PULSE_SCHEMA_ENCODE' : 'PULSE_SCHEMA_DECODE';
      failure.detail = Object.freeze({
        schemaId: String(schemaId),
        source: mode,
        backend: 'json-as',
        causeCode: cause && cause.code || null
      });
      failure.cause = cause;
      throw failure;
    } finally {
      exports.__unpin(pointer);
    }
  }

  const schemaCodecs = Object.freeze({
    ...preflightSchemaCodecs,
    version: 'pulse.canonical-native-json-as-schema-codecs.v2',
    backend: 'json-as',
    decodeJsonText(schemaId, text, source = 'json') {
      const normalized = preflightSchemaCodecs.decodeJsonText(schemaId, text, source);
      const filtered = preflightSchemaCodecs.encodeJsonText(schemaId, normalized, `${source}-preflight`);
      const output = nativeCodecRoundtrip('decode', schemaId, filtered);
      return preflightSchemaCodecs.decodeJsonText(schemaId, output, `${source}-postflight`);
    },
    encodeJsonText(schemaId, value, source = 'response') {
      const filtered = preflightSchemaCodecs.encodeJsonText(schemaId, value, `${source}-preflight`);
      const output = nativeCodecRoundtrip('encode', schemaId, filtered);
      preflightSchemaCodecs.decodeJsonText(schemaId, output, `${source}-postflight`);
      return output;
    }
  });
  const traceSink = Object.freeze({
    push(...events) {
      for (const event of events) trace.push(canonicalRuntime.redactRuntimeValue(event, sensitiveValues));
    },
    json(input, value) {
      const safeValue = value === undefined
        ? undefined
        : canonicalRuntime.redactRuntimeValue(value, sensitiveValues);
      const safeHeaders = input.headers === undefined
        ? undefined
        : canonicalRuntime.redactRuntimeValue(input.headers, sensitiveValues);
      trace.push(schemaCodecs.createTraceEvent({
        ...input,
        ...(safeHeaders === undefined ? {} : { headers: safeHeaders }),
        ...(safeValue === undefined ? {} : { semanticValue: safeValue }),
        target: input.target || 'native',
        provider: input.provider || adapter.id
      }));
    }
  });
  const plannedMaxBodyBytes = Number(plan.json && plan.json.limits && plan.json.limits.maxBytes || plan.schemas && plan.schemas.registry && plan.schemas.registry.maxBytes || 65536);
  const strict = options.strict === undefined ? plan.json && plan.json.strict === true : options.strict === true;
  const createContext = () => canonicalRuntime.createCanonicalContext({
    ...options,
    strict,
    maxBodyBytes: options.maxBodyBytes === undefined ? plannedMaxBodyBytes : options.maxBodyBytes,
    schemaCodecs,
    trace: traceSink,
    target: 'native',
    provider: adapter.id,
    reporting: options.reporting === undefined
      ? plan.logging && plan.logging.reporting && plan.logging.reporting.name
      : options.reporting,
    redactLogMessage(message) {
      return canonicalRuntime.redactRuntimeValue(message, sensitiveValues);
    }
  }, traceSink);
  let context = createContext();
  function value(handle) { return heap.get(handle); }
  function put(input) { return heap.put(input); }
  function requireHttpSurface(surface) {
    if (executionPlane === 'event') {
      throw new CanonicalNativeHostError(`Event execution cannot access HTTP-only Native surface ${surface}.`, 'PULSE_CANONICAL_NATIVE_EVENT_HTTP_SURFACE', { surface });
    }
  }
  function requireExecutionPlane(expected) {
    if (executionPlane !== expected) {
      throw new CanonicalNativeHostError(
        `Native ${expected} entry cannot run through an ${executionPlane} execution controller.`,
        'PULSE_CANONICAL_NATIVE_EXECUTION_PLANE_MISMATCH',
        { expected, actual: executionPlane }
      );
    }
  }
  function memory() {
    if (!instance || !instance.exports || !(instance.exports.memory instanceof WebAssembly.Memory)) throw new CanonicalNativeHostError('Native module memory is unavailable.', 'PULSE_CANONICAL_NATIVE_MEMORY_MISSING');
    return instance.exports.memory;
  }

  function gripHeaderPairs(input) {
    const pairs = [];
    if (Array.isArray(input)) {
      for (const pair of input) {
        if (Array.isArray(pair) && pair.length === 2) pairs.push([String(pair[0]), String(pair[1])]);
      }
    } else if (input && typeof input === 'object') {
      for (const [name, entry] of Object.entries(input)) {
        if (Array.isArray(entry)) {
          for (const item of entry) pairs.push([String(name), String(item)]);
        } else pairs.push([String(name), String(entry)]);
      }
    }
    return pairs;
  }

  function gripHeaderValue(input, name) {
    const lower = String(name).toLowerCase();
    if (input && typeof input.header === 'function') return input.header(name);
    const matches = gripHeaderPairs(input && input.headers !== undefined ? input.headers : input)
      .filter(([key]) => key.toLowerCase() === lower)
      .map(([, entry]) => entry);
    return matches.length > 0 ? matches.join(', ') : undefined;
  }

  function gripChannels(options) {
    const input = options && options.channels !== undefined
      ? options.channels
      : (options && options.channel !== undefined ? [options.channel] : []);
    if (!Array.isArray(input) || input.length === 0) {
      throw new CanonicalNativeHostError('GRIP framing requires at least one channel.', 'PULSE_GRIP_CHANNEL_INVALID');
    }
    return input.map((entry) => {
      const channel = typeof entry === 'string' ? entry.trim() : '';
      if (!channel || /[,\r\n]/.test(channel)) {
        throw new CanonicalNativeHostError('GRIP channel names must be non-empty strings without commas or line breaks.', 'PULSE_GRIP_CHANNEL_INVALID');
      }
      return channel;
    });
  }

  function gripSubscriptionHeaders(inputHeaders, options) {
    const mode = options && options.mode === undefined ? 'stream' : options && options.mode;
    if (!['stream', 'response'].includes(mode)) {
      throw new CanonicalNativeHostError('GRIP subscription mode must be stream or response.', 'PULSE_GRIP_MODE_UNSUPPORTED');
    }
    const headers = gripHeaderPairs(inputHeaders).filter(([name]) => !['grip-hold', 'grip-channel', 'grip-timeout'].includes(name.toLowerCase()));
    headers.push(['Grip-Hold', mode]);
    for (const channel of gripChannels(options || {})) headers.push(['Grip-Channel', channel]);
    if (options && options.timeoutMs !== undefined) {
      const timeout = Number(options.timeoutMs);
      if (!Number.isSafeInteger(timeout) || timeout < 0) {
        throw new CanonicalNativeHostError('GRIP timeoutMs must be a non-negative safe integer.', 'PULSE_GRIP_TIMEOUT_INVALID');
      }
      headers.push(['Grip-Timeout', String(timeout)]);
    }
    return Object.freeze(headers.map((pair) => Object.freeze(pair)));
  }

  let collectionAdmission;
  const pulseHost = {
    value_json(handle) {
      const text = JSON.stringify(value(handle) ?? null);
      if (Buffer.byteLength(text, 'utf8') > runtimeContract.CANONICAL_NATIVE_VALUE_TRANSFER_MAX_BYTES) throw new CanonicalNativeHostError('Native value transfer exceeds 1 MiB.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE');
      const exports = instance.exports;
      const pointer = exports.__new(text.length * 2, exports.pulse_schema_string_id());
      const view = new Uint16Array(memory().buffer, pointer, text.length);
      for (let index = 0; index < text.length; index++) view[index] = text.charCodeAt(index);
      return pointer;
    },
    value_undefined() { return put(undefined); },
    value_null() { return put(null); },
    value_boolean(input) { return put(Number(input) !== 0); },
    value_number(input) { return put(Number(input)); },
    workspace_number_value(handle) {
      const input = value(handle);
      if (typeof input !== 'number') throw new portableKv.PulseRuntimeContractError('PULSE_NUMERIC_WORKSPACE_INVALID', 'Workspace cell/index must be numeric.');
      return input;
    },
    workspace_check(offset, capacity, input) {
      options.requestBudget?.check(); options.signal?.throwIfAborted();
      if (!Number.isInteger(offset) || offset < 0 || offset >= capacity || capacity < 1 || capacity > 1024 || !Number.isFinite(input)) {
        throw new portableKv.PulseRuntimeContractError('PULSE_NUMERIC_WORKSPACE_INVALID', 'Workspace index/value is invalid.');
      }
      return offset;
    },
    resource_offset_value(handle) {
      const input = value(handle);
      if (typeof input !== 'number') throw new portableKv.PulseRuntimeContractError('PULSE_BINARY_RESOURCE_INVALID', 'Binary resource offset requires a number.');
      return input;
    },
    resource_check(offset, length, width) {
      options.requestBudget?.check();
      options.signal?.throwIfAborted();
      if (!Number.isSafeInteger(offset) || offset < 0 || length < 0 || width < 0 || offset > length || width > length - offset) {
        throw new portableKv.PulseRuntimeContractError('PULSE_BINARY_RESOURCE_INVALID', 'Binary resource read is invalid.');
      }
      return offset;
    },
    value_string(pointer, length) { return put(decodeAssemblyScriptString(memory(), pointer, length)); },
    effect_collection_count(handle, max, stateIndex) {
      const continuation = plan.continuations.find(c => c.stateIndex === stateIndex);
      if (collectionAdmission || continuation?.kind !== "effect-collection-v1" || continuation.effectIds.length !== max) throw new CanonicalNativeHostError("Invalid collection admission identity.", "PULSE_CANONICAL_NATIVE_CONTINUATION_MISMATCH");
      const input = value(handle);
      if (!Array.isArray(input) || !Number.isInteger(max) || max < 1 || max > 32) throw new portableKv.PulseRuntimeContractError('PULSE_EFFECT_COLLECTION_CAPACITY', 'Collection requires a bounded array and capacity 1–32.');
      if (input.length > max) throw new portableKv.PulseRuntimeContractError('PULSE_EFFECT_COLLECTION_OVERFLOW', 'Collection capacity exceeded.');
      if (input.length) collectionAdmission = { stateIndex, count: input.length };
      return input.length;
    },
    value_array() { return put([]); },
    value_array_push(arrayHandle, valueHandle) {
      const target = value(arrayHandle);
      if (!Array.isArray(target)) throw new CanonicalNativeHostError('value_array_push target is not an array.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE', { arrayHandle });
      memoryBudget?.write(target, String(target.length), value(valueHandle));
      target.push(value(valueHandle));
    },
    value_array_spread(arrayHandle, valueHandle) {
      const target = value(arrayHandle);
      const source = value(valueHandle);
      if (!Array.isArray(target) || !source || typeof source[Symbol.iterator] !== 'function') throw new CanonicalNativeHostError('value_array_spread requires iterable input.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE');
      const append = item => {
        memoryBudget?.write(target, String(target.length), item);
        target.push(item);
      };
      if (Array.isArray(source)) {
        const length = source.length;
        for (let index = 0; index < length; index++) append(source[index]);
      } else for (const item of source) append(item);
    },
    value_object() { return put({}); },
    value_object_set(objectHandle, keyHandle, valueHandle) {
      const target = value(objectHandle);
      if (!target || typeof target !== 'object') throw new CanonicalNativeHostError('value_object_set target is not an object.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE', { objectHandle });
      const key = String(value(keyHandle));
      memoryBudget?.write(target, key, value(valueHandle));
      target[key] = value(valueHandle);
    },
    value_object_spread(objectHandle, valueHandle) {
      const target = value(objectHandle);
      const source = value(valueHandle);
      if (!target || typeof target !== 'object') throw new CanonicalNativeHostError('value_object_spread target is not an object.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE');
      if (source === null || source === undefined) return;
      // String spreading materializes one property per UTF-16 code unit.
      // Reserve that capacity before asking the engine to enumerate its keys.
      if (typeof source === 'string') memoryBudget?.charge(source.length,
        source.length * (runtimeContract.CANONICAL_NATIVE_READ_LOOP_MEMORY.valueBytes + runtimeContract.CANONICAL_NATIVE_READ_LOOP_MEMORY.edgeBytes));
      for (const key of Object.keys(source)) {
        memoryBudget?.write(target, key, source[key]);
        target[key] = source[key];
      }
    },
    value_property(objectHandle, keyHandle) {
      const target = value(objectHandle);
      if (target === null || target === undefined) throw new CanonicalNativeHostError('Cannot read a property from null or undefined.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE', { objectHandle });
      return put(target[String(value(keyHandle))]);
    },
    value_property_set(objectHandle, keyHandle, valueHandle) {
      const target = value(objectHandle);
      if (target === null || target === undefined) throw new CanonicalNativeHostError('Cannot write a property on null or undefined.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE', { objectHandle });
      const assigned = value(valueHandle);
      memoryBudget?.write(target, String(value(keyHandle)), assigned);
      target[String(value(keyHandle))] = assigned;
      return valueHandle;
    },
    value_element(objectHandle, keyHandle) {
      const target = value(objectHandle);
      if (target === null || target === undefined) throw new CanonicalNativeHostError('Cannot read an element from null or undefined.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE', { objectHandle });
      return put(target[value(keyHandle)]);
    },
    value_element_set(objectHandle, keyHandle, valueHandle) {
      const target = value(objectHandle);
      if (target === null || target === undefined) throw new CanonicalNativeHostError('Cannot write an element on null or undefined.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE', { objectHandle });
      const assigned = value(valueHandle);
      memoryBudget?.write(target, value(keyHandle), assigned);
      target[value(keyHandle)] = assigned;
      return valueHandle;
    },
    value_binary(operatorIndex, leftHandle, rightHandle) {
      const operator = runtimeContract.CANONICAL_NATIVE_BINARY_OPERATORS[Number(operatorIndex)];
      return put(binary(operator, value(leftHandle), value(rightHandle)));
    },
    value_unary(operatorIndex, valueHandle) {
      const operator = runtimeContract.CANONICAL_NATIVE_UNARY_OPERATORS[Number(operatorIndex)];
      return put(unary(operator, value(valueHandle)));
    },
    value_truthy(valueHandle) { return value(valueHandle) ? 1 : 0; },
    value_string_trim(valueHandle) {
      const input = value(valueHandle);
      if (typeof input !== 'string') throw new CanonicalNativeHostError('String trim requires a string value.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE');
      return put(input.trim());
    },
    value_nullish(valueHandle) { return value(valueHandle) === null || value(valueHandle) === undefined ? 1 : 0; },
    log(level, messageHandle) {
      const methods = Object.freeze({ 1: 'error', 2: 'warn', 3: 'info', 4: 'debug' });
      const method = methods[Number(level)];
      if (!method) return;
      const message = value(messageHandle);
      if (typeof message !== 'string') return;
      try { context.ctx.log[method](message); }
      catch (_) { /* Logging is best effort at the host boundary. */ }
    },
    request_method() { requireHttpSurface('ctx.req.method'); return put(context.ctx.req.method); },
    request_url() { requireHttpSurface('ctx.req.url'); return put(context.ctx.req.url); },
    request_execution_metadata() {
      throw new CanonicalNativeHostError('Execution metadata requires Fastly Compute.', 'PULSE_FASTLY_EXECUTION_UNSUPPORTED');
    },
    request_path() { requireHttpSurface('ctx.req.path'); return put(context.ctx.req.path); },
    package_http_version() { return 1; },
    request_headers() { requireHttpSurface('ctx.req.headers'); return put(context.ctx.req.headers); },
    request_header(nameHandle) {
      requireHttpSurface('ctx.req.header');
      const name = String(value(nameHandle)).toLowerCase();
      const header = context.ctx.req.headers.find(([key]) => String(key).toLowerCase() === name);
      return put(header ? header[1] : undefined);
    },
    request_body() {
      requireHttpSurface('ctx.req.body');
      if (!options.incomingBody || adapter.id !== 'node') throw new CanonicalNativeHostError('Incoming forwarding requires an admitted Node request owner.', 'PULSE_REQUEST_FORWARDING_UNAVAILABLE');
      return put(options.incomingBody.marker());
    },
    request_text() {
      requireHttpSurface('ctx.req.text');
      if (options.incomingBody) throw new CanonicalNativeHostError('Native forwarding/transform admission cannot also project structured request bytes.', 'PULSE_REQUEST_BODY_OWNERSHIP');
      return put(context.ctx.req.text());
    },
    request_json(schemaHandle) {
      requireHttpSurface('ctx.req.json');
      if (options.incomingBody) throw new CanonicalNativeHostError('Native forwarding/transform admission cannot also project structured request bytes.', 'PULSE_REQUEST_BODY_OWNERSHIP');
      const schema = value(schemaHandle);
      return put(schema === undefined ? context.ctx.req.json() : context.ctx.req.json(schema));
    },
    router_match(pathHandle, patternHandle) { return put(routerMatch(value(pathHandle), value(patternHandle))); },
    router_param(pathHandle, patternHandle, nameHandle) { return put(routerParam(value(pathHandle), value(patternHandle), value(nameHandle))); },
    response_json(valueHandle, optionsHandle) { requireHttpSurface('ctx.json'); return put(context.ctx.json(value(valueHandle), value(optionsHandle))); },
    schema_encode(valueHandle, schemaHandle) { return put(context.ctx.encodeJson(value(valueHandle), value(schemaHandle))); },
    schema_decode(textHandle, schemaHandle) { return put(context.ctx.decodeJson(value(textHandle), value(schemaHandle))); },
    response_text(valueHandle, optionsHandle) { requireHttpSurface('ctx.text'); return put(context.ctx.text(value(valueHandle), value(optionsHandle))); },
    response_custom(valueHandle) { requireHttpSurface('ctx.response'); return put(context.ctx.response(value(valueHandle))); },
    grip_is_websocket() {
      requireHttpSurface('grip.isWebSocket');
      const request = context.ctx.req;
      const contentType = String(gripHeaderValue(request, 'content-type') || '').toLowerCase();
      const accept = String(gripHeaderValue(request, 'accept') || '').toLowerCase();
      const upgrade = String(gripHeaderValue(request, 'upgrade') || '').toLowerCase();
      const connection = String(gripHeaderValue(request, 'connection') || '').toLowerCase();
      return put(
        contentType.includes('application/websocket-events')
        || accept.includes('application/websocket-events')
        || (upgrade === 'websocket' && connection.split(',').some((entry) => entry.trim() === 'upgrade'))
      );
    },
    grip_subscribe(responseHandle, optionsHandle) {
      requireHttpSurface('grip.subscribe');
      const response = value(responseHandle);
      const optionsValue = value(optionsHandle);
      if (!response || typeof response !== 'object') {
        throw new CanonicalNativeHostError('grip.subscribe requires a canonical response.', 'PULSE_GRIP_RESPONSE_REQUIRED');
      }
      return put(Object.freeze({
        ...response,
        headers: gripSubscriptionHeaders(response.headers, optionsValue || {})
      }));
    },
    grip_handoff(optionsHandle) {
      requireHttpSurface('grip.handoff');
      const optionsValue = value(optionsHandle);
      if (!optionsValue || typeof optionsValue !== 'object' || Array.isArray(optionsValue)) {
        throw new CanonicalNativeHostError('grip.handoff requires a static options object.', 'PULSE_GRIP_OPTIONS_REQUIRED');
      }
      const headers = gripHeaderPairs(optionsValue.headers);
      if (!headers.some(([name]) => name.toLowerCase() === 'content-type')) {
        headers.push(['Content-Type', 'application/websocket-events']);
      }
      const framed = gripSubscriptionHeaders(headers, optionsValue);
      const status = optionsValue.status === undefined ? 200 : Number(optionsValue.status);
      if (!Number.isSafeInteger(status) || status < 200 || status > 599) {
        throw new CanonicalNativeHostError('GRIP handoff status must be an integer from 200 through 599.', 'PULSE_GRIP_STATUS_INVALID');
      }
      return put(Object.freeze({
        status,
        kind: optionsValue.body === undefined || optionsValue.body === null || String(optionsValue.body).length === 0 ? 'empty' : 'text',
        bodyClass: 'structured',
        body: optionsValue.body === undefined || optionsValue.body === null ? '' : String(optionsValue.body),
        headers: framed,
        builder: 'grip.handoff'
      }));
    },
    kv_namespace(nameHandle) { return put(Object.freeze({ kind: 'kv-namespace', name: String(value(nameHandle)) })); },
    fetch_json(responseHandle, schemaHandle) {
      const response = value(responseHandle);
      if (!response || typeof response.json !== 'function') throw new CanonicalNativeHostError('fetch_json requires a structured fetch response.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE');
      const schema = value(schemaHandle);
      return put(schema === undefined ? response.json() : response.json(schema));
    },
    fetch_text(responseHandle) {
      const response = value(responseHandle);
      if (!response || typeof response.text !== 'function') throw new CanonicalNativeHostError('fetch_text requires a structured fetch response.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE');
      return put(response.text());
    },
    fetch_header(responseHandle, nameHandle) {
      const response = value(responseHandle);
      if (!response || typeof response.header !== 'function') throw new CanonicalNativeHostError('fetch_header requires a fetch response.', 'PULSE_CANONICAL_NATIVE_VALUE_TYPE');
      return put(response.header(value(nameHandle)));
    },
    output_close() {
      if (!options.outputExecution) throw new portableKv.PulseRuntimeContractError('PULSE_OUTPUT_UNAVAILABLE', 'Generated output requires Node HTTP execution.');
      return put(options.outputExecution.close());
    },
    effect_begin(effectIndex, payloadHandle) {
      options.outputExecution?.assertEffect();
      const index = Number(effectIndex);
      const effect = plan.effects && plan.effects[index];
      if (!effect) throw new CanonicalNativeHostError(`Native module requested unknown effect index ${index}.`, 'PULSE_CANONICAL_NATIVE_EFFECT_INDEX_INVALID', { effectIndex: index });
      const payload = value(payloadHandle);
      // Admission happens while the guest builds its suspension group. A bad
      // later member throws before the host dispatch loop starts any member.
      if (effect.kind === 'fetch' && (options.incomingBody || plan.continuations.find(c => c.id === effect.continuationId)?.kind === 'effect-collection-v1')) {
        const admitted = canonicalRuntime.normalizeProviderEffect(nativeEffect(effect, payload), schemaCodecs, { ...options, strict, target: 'native', provider: adapter.id });
        if (admitted.init.bodyMode === 'incoming-request-v1') options.incomingBody?.claim(admitted.init.body, admitted.init);
      }
      if (effect.kind === 's3.putBody') {
        if (!options.incomingBody || effect.grouped || adapter.id !== 'node') throw new CanonicalNativeHostError(
          'Native upload requires an exclusive Node request body.', 'PULSE_REQUEST_BODY_OWNERSHIP');
        options.incomingBody.claimUpload(options.incomingBody.marker());
      }
      const kvAdmission = portableKv.isConditionalKv(effect.kind) ? portableKv.admitConditionalKv(nativeEffect(effect, payload), options) : undefined;
      if (kvAdmission) portableKv.registerKvRedactions(kvAdmission, (value) => sensitiveValues.add(value));
      const ticket = invocations.open(index, effect.id);
      if (kvAdmission) kvAdmissions.set(index, kvAdmission);
      pending.push(Object.freeze({ index, effect, payload, ticket, ...(kvAdmission ? { kvAdmission } : {}) }));
    }
  };

  const env = {};
  for (const item of moduleShape.imports.filter((entry) => entry.module === 'env')) {
    if (item.kind !== 'function') continue;
    if (item.name === 'abort') {
      env.abort = (messagePointer, filePointer, line, column) => {
        const message = decodeAssemblyScriptString(memory(), messagePointer, new DataView(memory().buffer).getUint32((Number(messagePointer) >>> 0) - 4, true) >>> 1);
        const file = decodeAssemblyScriptString(memory(), filePointer, new DataView(memory().buffer).getUint32((Number(filePointer) >>> 0) - 4, true) >>> 1);
        throw new CanonicalNativeHostError(`AssemblyScript abort: ${message}`, 'PULSE_CANONICAL_NATIVE_AS_ABORT', { file, line, column });
      };
    } else if (item.name === 'seed') env.seed = () => 0;
    else env[item.name] = () => { throw new CanonicalNativeHostError(`Unsupported AssemblyScript env import ${item.name}.`, 'PULSE_CANONICAL_NATIVE_ENV_IMPORT_UNSUPPORTED', { name: item.name }); };
  }

  let applicationError = 0;
  const applicationErrors = executionPlane === 'http' && (plan.routing?.entries || []).some(entry => entry.kind === 'error');
  function captureApplicationError(error) {
    if (options.outputExecution?.started) return false;
    if (!applicationErrors || options.signal?.aborted || !portableKv.isApplicationError(error)) return false;
    if (!applicationError) {
      const safe = canonicalRuntime.redactRuntimeError(error, sensitiveValues);
      applicationError = put(Object.freeze({ name: safe.name, code: safe.code, message: safe.message }));
    }
    return true;
  }
  if (applicationErrors) for (const [name, implementation] of Object.entries(pulseHost)) {
    pulseHost[name] = (...args) => {
      if (applicationError) return 0;
      try { return implementation(...args); }
      catch (error) { if (!captureApplicationError(error)) throw error; return 0; }
    };
  }
  pulseHost.router_error_take = () => { const error = applicationError; applicationError = 0; return error; };
  const linkedInitialization = moduleShape.exports.some(entry => entry.name === '__pulse_initialize');
  const initializer = linkedInitialization ? require('./native-initialization').createNativeInitializer(() => instance.exports.__pulse_initialize()) : null;
  if (initializer) for (const [name, implementation] of Object.entries(pulseHost)) {
    pulseHost[name] = (...args) => { initializer.assertReady(); return implementation(...args); };
  }
  try {
    instance = new WebAssembly.Instance(module, { pulse_host: pulseHost, env });
    initializer?.run();
  } catch (error) { closeAfterFailure(); throw error; }
  if (initializer) Object.defineProperty(instance, 'exports', {
    value: Object.freeze({ ...instance.exports, __pulse_initialize: initializer.run }), configurable: true
  });
  if (schemaIndexes.size > 0) {
    const available = new Set(moduleShape.exports.map((entry) => entry.name));
    const missingSchemaExports = runtimeContract.CANONICAL_NATIVE_SCHEMA_EXPORT_NAMES.filter((name) => !available.has(name));
    if (missingSchemaExports.length > 0) {
      throw new CanonicalNativeHostError(
        'Native module is missing its generated schema codec ABI.',
        'PULSE_CANONICAL_NATIVE_SCHEMA_ABI_MISSING',
        { missing: missingSchemaExports, schemaIds: [...schemaIndexes.keys()] }
      );
    }
  }
  if (instance.exports.pulse_abi_version() !== runtimeContract.CANONICAL_NATIVE_ABI_VERSION) {
    throw new CanonicalNativeHostError('Native module ABI version mismatch.', 'PULSE_CANONICAL_NATIVE_ABI_VERSION_MISMATCH', { expected: runtimeContract.CANONICAL_NATIVE_ABI_VERSION, actual: instance.exports.pulse_abi_version() });
  }
  const eventReachable = Boolean(plan.events && plan.events.catalog && plan.events.catalog.events.length > 0);
  if (eventReachable && instance.exports.pulse_event_abi_version() !== eventContract.EVENT_NATIVE_ABI_EXTENSION.abiVersion) {
    throw new CanonicalNativeHostError('Native module event ABI version mismatch.', 'PULSE_CANONICAL_NATIVE_EVENT_ABI_VERSION_MISMATCH', {
      expected: eventContract.EVENT_NATIVE_ABI_EXTENSION.abiVersion,
      actual: instance.exports.pulse_event_abi_version()
    });
  }
  if (lifecycle) {
    // Guard the host-visible ABI, including external controller callers. Keep
    // guest bytes/imports unchanged. Trusted host code can instantiate the raw
    // module itself; this view is an execution contract, not a security sandbox.
    const exports = { ...instance.exports };
    for (const name of ['pulse_set_effect_result', 'pulse_package_set_effect_failure']) {
      const setter = exports[name];
      if (!setter) continue;
      exports[name] = (effect, result) => {
        if (closing || invocations.closed || !Number.isInteger(effect) || effect < 0 || effect >= plan.effects.length) return runtimeContract.CANONICAL_NATIVE_RESULT_STATUS.REJECTED;
        if (!lifecycle.guard('effect.result', effect, result)) return runtimeContract.CANONICAL_NATIVE_RESULT_STATUS.REJECTED;
        if (closing || invocations.closed) return runtimeContract.CANONICAL_NATIVE_RESULT_STATUS.REJECTED;
        return setter(effect, result);
      };
    }
    Object.defineProperty(instance, 'exports', { value: Object.freeze(exports) });
  }
  const actualPlanHash = decodePlanHash(instance);
  if (actualPlanHash !== plan.planHash) throw new CanonicalNativeHostError('Native module plan hash does not match its supplied plan.', 'PULSE_CANONICAL_NATIVE_PLAN_HASH_MISMATCH', { expected: plan.planHash, actual: actualPlanHash });
  const nativeCrypto = createNativeGuestSourceCryptoVerifier({
    plan,
    exports: instance.exports
  });

  function takePending() {
    const items = pending.splice(0, pending.length);
    return Object.freeze(items);
  }

  function prepareEffectResult(index, rawResult) {
    const effectIndex = Number(index);
    const effect = plan.effects && plan.effects[effectIndex];
    if (!effect) {
      throw new CanonicalNativeHostError(`Native host cannot prepare an unknown effect index ${effectIndex}.`, 'PULSE_CANONICAL_NATIVE_EFFECT_INDEX_INVALID', { effectIndex });
    }

    let result = portableKv.isConditionalKv(effect.kind) ? portableKv.normalizeConditionalKvResult(kvAdmissions.get(effectIndex) || effect, rawResult, options) : rawResult;
    if (effect.kind === 'time.now') result = require('@pulse-compute/runtime/host').normalizeTimeResult(rawResult);
    if (effect.kind === 'event.emit' && result !== undefined) {
      throw new canonicalRuntime.CanonicalRuntimeError(
        'EventAcceptanceError',
        'PULSE_RUNTIME_EVENT_EMIT_ACCEPTANCE_INVALID',
        'Pulse event emit providers must acknowledge host acceptance with undefined.',
        { receivedType: Array.isArray(result) ? 'array' : result === null ? 'null' : typeof result }
      );
    }
    if (effect.kind === 'fetch' || (effect.result && effect.result.valueKind === 'opaque-response')) {
      const response = effect.kind === 'fetch'
        ? nativeFetchResponseContract(effect)
        : Object.freeze({ responseMode: 'opaque', projection: 'response' });
      result = canonicalRuntime.normalizeFetchResponse(rawResult, effect.id, adapter.id, schemaCodecs, {
        maxBytes: options.maxFetchBodyBytes || options.maxStructuredBodyBytes || options.maxBodyBytes,
        strict,
        responseMode: response.responseMode,
        trace: traceSink,
        target: 'native',
        provider: adapter.id,
        effectId: effect.id,
        groupId: effect.groupKey
      });
    }

    const decoder = effect.result && effect.result.decoder;
    if (decoder && (decoder.kind === 'json' || decoder.kind === 'jsonWithStatus')) {
      const decoderArguments = (decoder.arguments || []).map((argument) => staticDecoderArgument(argument, effect));
      result = decoder.kind === 'jsonWithStatus'
        ? Object.freeze({ status: result.status, value: result.ok ? result.json(...decoderArguments) : null })
        : result.json(...decoderArguments);
    } else if (decoder && decoder.kind === 'text') {
      result = result.text();
    }

    if (effect.kind === 'secret.get' && typeof result === 'string') sensitiveValues.add(result);
    return result;
  }

  function guardSettlement(ticket, result) {
    invocations.assertPending(ticket);
    if (closing || !lifecycle.guard('effect.settle', ticket.slot, ticket, result)) {
      throw new CanonicalNativeHostError('Native lifecycle service rejected settlement.', 'PULSE_CANONICAL_NATIVE_LIFECYCLE_REJECTED');
    }
  }

  function setEffectResult(ticket, result) {
    if (lifecycle) guardSettlement(ticket, result);
    return invocations.settle(ticket, () => {
      try {
        const handle = put(result);
        const accepted = lifecycle
          ? lifecycle.around('effect.deliver', [ticket.slot, result], () => instance.exports.pulse_set_effect_result(ticket.slot, handle))
          : instance.exports.pulse_set_effect_result(ticket.slot, handle);
        if (accepted !== runtimeContract.CANONICAL_NATIVE_RESULT_STATUS.ACCEPTED) {
          throw new CanonicalNativeHostError('Native module rejected an invocation result.', 'PULSE_CANONICAL_NATIVE_EFFECT_INDEX_INVALID', { effectIndex: ticket.slot, errorCode: instance.exports.pulse_last_error_code() });
        }
        kvAdmissions.delete(ticket.slot);
        return handle;
      } catch (error) { closeAfterFailure(); throw error; }
    });
  }

  function setEffectFailure(ticket) {
    if (lifecycle) guardSettlement(ticket, undefined);
    return invocations.settle(ticket, () => {
      try {
        const accepted = lifecycle
          ? lifecycle.around('effect.deliver', [ticket.slot, undefined], () => instance.exports.pulse_package_set_effect_failure(ticket.slot))
          : instance.exports.pulse_package_set_effect_failure(ticket.slot);
        if (accepted !== runtimeContract.CANONICAL_NATIVE_RESULT_STATUS.ACCEPTED) {
          throw new CanonicalNativeHostError('Native package rejected an invocation failure.', 'PULSE_CANONICAL_NATIVE_EFFECT_INDEX_INVALID');
        }
        kvAdmissions.delete(ticket.slot);
      } catch (error) { closeAfterFailure(); throw error; }
    });
  }

  function resultValue() {
    if (executionPlane === 'event') return invocationState === 'completed' ? eventResult : undefined;
    return rawResultValue();
  }
  function validateEventResult() {
    try {
      const output = rawResultValue();
      if (activeEvent.resultSchemaId === undefined) {
        if (output !== undefined) throw new TypeError('Event without resultSchema must complete with void.');
        return undefined;
      }
      const snapshot = eventContract.normalizeEventExecutionResult({
        version: eventContract.EVENT_EXECUTION_RESULT_VERSION, status: 'completed', result: output
      }, options.eventLimits).result;
      const validated = schemaCodecs.decode(activeEvent.resultSchemaId, snapshot, 'event-result');
      return eventContract.normalizeEventExecutionResult({
        version: eventContract.EVENT_EXECUTION_RESULT_VERSION, status: 'completed', result: validated
      }, options.eventLimits).result;
    } catch (_) {
      throw new CanonicalNativeHostError('Event result does not match its declaration.', 'PULSE_CANONICAL_NATIVE_EVENT_RESULT_INVALID');
    }
  }
  function rawResultValue() {
    const handle = instance.exports.pulse_result_handle();
    return handle === 0 ? undefined : value(handle);
  }

  let activeEvent;
  function startEvent(inputFrame) {
    requireExecutionPlane('event');
    if (invocationState === 'closed') invocations.assertOpen();
    if (closing || running || entering || invocationState === 'active' || instance.exports.pulse_pending_count() > 0) {
      throw new CanonicalNativeHostError('Native invocation is already active.', 'PULSE_CANONICAL_NATIVE_INVOCATION_ACTIVE');
    }
    entering = true;
    try { return enterEvent(inputFrame); }
    finally { entering = false; }
  }
  function enterEvent(inputFrame) {
    if (!eventReachable) {
      throw new CanonicalNativeHostError('Native plan does not contain an event entry.', 'PULSE_CANONICAL_NATIVE_EVENT_UNREACHABLE');
    }
    const frame = eventContract.normalizeEventFrame(inputFrame, options.eventLimits);
    const selected = plan.events.catalog.events.find((entry) => entry.type === frame.type);
    if (!selected) {
      throw new CanonicalNativeHostError(`Native event type ${JSON.stringify(frame.type)} is not registered.`, 'PULSE_CANONICAL_NATIVE_EVENT_HANDLER_NOT_FOUND', { type: frame.type });
    }
    if (selected.schemaId !== frame.schemaId) {
      throw new CanonicalNativeHostError('Native event frame schema does not match its registration.', 'PULSE_CANONICAL_NATIVE_EVENT_SCHEMA_MISMATCH', {
        type: frame.type,
        expectedSchemaId: selected.schemaId,
        actualSchemaId: frame.schemaId
      });
    }
    const validated = frame.schemaId === null
      ? frame
      : eventContract.normalizeEventFrame({
          ...frame,
          payload: schemaCodecs.decode(frame.schemaId, frame.payload, 'event-ingress')
        }, options.eventLimits);
    // Validate ingress before retiring the previous invocation's observable
    // result. Only successful completion permits reuse; close/failure is final.
    options.requestBudget?.check();
    if (options.signal?.aborted) throw nativeRequestCancelled(options.signal);
    if (invocationState === 'completed') {
      memoryBudget = createMemoryBudget();
      heap = new ValueHeap(memoryBudget);
      invocations = createInvocations();
      trace.length = 0;
      sensitiveValues.clear();
      for (const value of initialSensitiveValues) sensitiveValues.add(value);
      collectionAdmission = undefined;
      applicationError = 0;
      activeEvent = undefined;
      eventResult = undefined;
      context = createContext();
    }
    const payloadHandle = frame.schemaId === null ? 0 : put(validated.payload);
    activeEvent = Object.freeze({
      runtimeId: selected.runtimeId,
      stableId: selected.stableId,
      type: selected.type,
      schemaId: selected.schemaId,
      ...(selected.resultSchemaId === undefined ? {} : { resultSchemaId: selected.resultSchemaId }),
      payloadHandle
    });
    return run(() => instance.exports.pulse_event_start(selected.runtimeId, payloadHandle));
  }

  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) onAbort();
  return Object.freeze({
    version: runtimeContract.CANONICAL_NATIVE_HOST_VERSION,
    plan,
    module,
    instance,
    exports: instance.exports,
    get heap() { return heap; },
    adapter,
    get context() { return context; },
    schemaCodecs,
    trace,
    traceSink,
    sensitiveValues,
    cryptoVerifier: nativeCrypto.verifier,
    cryptoRealization: nativeCrypto.realization,
    executionPlane,
    ...(lifecycle ? { lifecycle: lifecycle.plan } : {}),
    start() { requireExecutionPlane('http'); return run(() => instance.exports.pulse_start()); },
    startEvent,
    eventSelection() { return activeEvent; },
    resume() { return run(() => instance.exports.pulse_resume()); },
    close,
    assertPendingEffect(ticket) { return invocations.assertPending(ticket); },
    pendingEffects: takePending,
    prepareEffectResult,
    captureApplicationError,
    consumeCollectionAdmission(stateIndex, count) {
      if (!collectionAdmission || collectionAdmission.stateIndex !== stateIndex || collectionAdmission.count !== count) throw new CanonicalNativeHostError('Collection active count differs from admitted input.', 'PULSE_CANONICAL_NATIVE_CONTINUATION_MISMATCH');
      collectionAdmission = undefined;
    },
    setEffectResult,
    setEffectFailure,
    resultValue,
    response() { requireHttpSurface('HTTP completion'); return canonicalRuntime.finalResponse(resultValue(), context.ctx.req.method); },
    programCounter() { return instance.exports.pulse_program_counter(); },
    continuationState() { return instance.exports.pulse_continuation_state(); },
    lastErrorCode() { return instance.exports.pulse_last_error_code(); },
    wasmSha256: sha256(wasm)
  });
}

function redactValue(value, sensitiveValues) {
  return canonicalRuntime.redactRuntimeValue(value, sensitiveValues);
}

function nativeEventCancelled(message) {
  return new CanonicalNativeHostError(message, 'PULSE_CANONICAL_NATIVE_EVENT_CANCELLED');
}

function nativeRequestCancelled(signal) {
  if (['PULSE_REQUEST_DEADLINE_EXCEEDED', 'PULSE_REQUEST_CLOCK_INVALID'].includes(signal.reason?.code)) return signal.reason;
  return new portableKv.PulseRuntimeContractError('PULSE_RUNTIME_EFFECT_ABORTED',
    signal.reason instanceof Error ? signal.reason.message : 'Native execution was cancelled.',
    { cause: signal.reason });
}

function raceNativeSignal(value, signal, eventMode = true) {
  if (!signal) return Promise.resolve(value);
  const cancelled = () => eventMode ? nativeEventCancelled('Native event execution was cancelled during effect dispatch.')
    : nativeRequestCancelled(signal);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, result) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      callback(result);
    };
    const onAbort = () => finish(reject, cancelled());
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(value).then(
      (result) => finish(resolve, result),
      (error) => finish(reject, error)
    );
    // Dispatch may have cancelled synchronously before returning this promise.
    // Observe it even then: late completion cannot regain execution authority,
    // and a late provider failure must not become an unhandled rejection.
    if (signal.aborted) onAbort();
  });
}

async function executeCanonicalNativeInvocation(compiled, options = {}, invocation = Object.freeze({ plane: 'http' })) {
  const ownedResponseBodies = new Set();
  let responseBodyTransferred, invocationClosed = false;
  const cleanup = (kind, work) => options.executionObserver ? options.executionObserver.cleanup(kind, work) : work();
  const cancelledBodies = new WeakSet();
  const cancelBody = body => {
    if (cancelledBodies.has(body)) return;
    cancelledBodies.add(body);
    try {
      Promise.resolve(cleanup('body', () => {
        if (typeof body.cancel === 'function') return body.cancel();
        if (typeof body.destroy === 'function' && !body.closed) return new Promise(resolve => {
          body.once('close', resolve); body.on('error', () => {}); body.destroy();
        });
      })).catch(() => {});
    } catch (_) { /* observer records failure; preserve the request outcome */ }
  };
  options = { ...options, cancelResponseBody: cancelBody, registerResponseBody(body) {
    if (invocationClosed) cancelBody(body);
    else ownedResponseBodies.add(body);
  } };
  const eventMode = invocation && invocation.plane === 'event';
  const maxEffects = normalizeMaxEffects(options.maxEffects);
  const controller = instantiateCanonicalNativeModule(compiled, { ...options, executionPlane: eventMode ? 'event' : 'http' });
  const adapter = controller.adapter;
  const packageArtifacts = Object.freeze([
    ...(Array.isArray(options.packageArtifacts)
      ? options.packageArtifacts
      : compiled && Array.isArray(compiled.realizationArtifacts)
        ? compiled.realizationArtifacts
        : [])
  ]);
  const executionId = String(options.executionId || `canonical-native-${eventMode ? 'event-' : ''}${++executionSequence}`);
  const resolutionOrder = [];
  const continuations = [];
  let effectCount = 0;
  let status;
  let executionFailure;
  let activeContinuation;
  try {
    if (!eventMode && options.signal?.aborted) throw nativeRequestCancelled(options.signal);
    if (eventMode && options.signal && options.signal.aborted) {
      throw nativeEventCancelled('Native event execution was cancelled before handler entry.');
    }
    options.requestBudget?.check();
    status = eventMode ? controller.startEvent(invocation.frame) : controller.start();
    while (status === runtimeContract.CANONICAL_NATIVE_RUN_STATUS.SUSPENDED) {
      if (eventMode && options.signal && options.signal.aborted) {
        throw nativeEventCancelled('Native event execution was cancelled while suspended.');
      }
      options.requestBudget?.check();
      const pending = controller.pendingEffects();
      if (pending.length !== controller.exports.pulse_pending_count()) {
        throw new CanonicalNativeHostError('Native pending-effect count differs from host queue.', 'PULSE_CANONICAL_NATIVE_PENDING_MISMATCH', { moduleCount: controller.exports.pulse_pending_count(), hostCount: pending.length });
      }
      const continuationState = controller.continuationState();
      const continuation = controller.plan.continuations.find((entry) => Number(entry.stateIndex) === Number(continuationState));
      if (!continuation) throw new CanonicalNativeHostError('Native suspension references an unknown continuation state.', 'PULSE_CANONICAL_NATIVE_CONTINUATION_MISMATCH', { continuationState });
      if (continuation.kind === 'effect-collection-v1') controller.consumeCollectionAdmission(continuationState, pending.length);
      const pendingEffectIds = pending.map((entry) => entry.effect.id);
      if (JSON.stringify(pendingEffectIds) !== JSON.stringify(continuation.kind === 'effect-collection-v1' && pendingEffectIds.length > 0 ? continuation.effectIds.slice(0, pendingEffectIds.length) : continuation.effectIds)) {
        throw new CanonicalNativeHostError('Native pending effects do not match the continuation contract.', 'PULSE_CANONICAL_NATIVE_CONTINUATION_MISMATCH', { continuationId: continuation.id, expected: continuation.effectIds, actual: pendingEffectIds });
      }
      activeContinuation = {
        id: continuation.id,
        invocationId: `continuation-${pending[0].ticket.invocationId}`,
        kind: continuation.kind,
        effectIds: Object.freeze([...pendingEffectIds]),
        stateIndex: continuationState,
        state: 'waiting',
        states: ['created', 'waiting']
      };
      continuations.push(activeContinuation);
      controller.trace.push(Object.freeze(redactValue({ type: 'native-continuation-waiting', executionId, continuationId: continuation.id, invocationId: activeContinuation.invocationId, continuationState, effectIds: Object.freeze([...pendingEffectIds]) }, controller.sensitiveValues)));
      if (effectCount + pending.length > maxEffects) {
        throw new CanonicalNativeHostError(
          eventMode
            ? `Pulse event invocation exceeded the maximum of ${maxEffects} execution-owned effects.`
            : `Pulse request exceeded the maximum of ${maxEffects} request-owned effects.`,
          'PULSE_RUNTIME_EFFECT_LIMIT_EXCEEDED',
          { effectCount, pendingEffects: pending.length, maxEffects, executionKind: eventMode ? 'event' : 'request' }
        );
      }
      effectCount += pending.length;

      if (pending.length > 1 && pending.some(entry => entry.effect.kind.startsWith('output.'))) throw new portableKv.PulseRuntimeContractError('PULSE_OUTPUT_PARALLEL_FORBIDDEN', 'Output effects cannot be grouped.');
      const settled = await raceNativeSignal(Promise.allSettled(pending.map(async (entry) => {
        options.requestBudget?.check();
        if (eventMode && options.signal && options.signal.aborted) {
          throw nativeEventCancelled('Native event execution was cancelled before effect dispatch.');
        }
        const rawEffect = { ...nativeEffect(entry.effect, entry.payload), ...entry.kvAdmission };
        const conditional = portableKv.isConditionalKv(rawEffect.kind);
        const privateEffect = rawEffect.kind === 'package.invoke' || rawEffect.kind.startsWith('output.') || conditional || ((controller.plan.packages && controller.plan.packages.effects) || []).some((item) =>
          item.package === entry.effect.package && item.contractId === entry.effect.contractId && item.operation === entry.effect.operation
          && item.redaction && Object.keys(item.redaction).length > 0);
        const normalized = canonicalRuntime.normalizeProviderEffect(rawEffect, controller.schemaCodecs, {
          ...options,
          strict: options.strict === undefined
            ? controller.plan.json && controller.plan.json.strict === true
            : options.strict === true,
          trace: controller.traceSink,
          target: 'native',
          provider: adapter.id
        });
        controller.assertPendingEffect(entry.ticket);
        controller.trace.push(Object.freeze(redactValue({ type: 'native-effect-start', executionId, invocationId: entry.ticket.invocationId, provider: adapter.id, effectId: normalized.id, kind: normalized.kind, payload: privateEffect ? '<redacted>' : entry.payload }, controller.sensitiveValues)));
        const fetchTiming = entry.effect.fetchTiming ? portableKv.createFetchTiming(options.fetchClock) : undefined;
        const effectExecution = {
          fetchTiming,
          ...options,
          executionId,
          invocationId: entry.ticket.invocationId,
          metadata: compiled && compiled.plan ? compiled.plan.canonical : controller.plan.canonical,
          plan: controller.plan,
          packageArtifacts,
          cryptoVerifier: controller.cryptoVerifier,
          cryptoRealization: controller.cryptoRealization,
          trace: controller.trace,
          registerRedactionValue(value) {
            if (typeof value === 'string' && value.length > 0) controller.sensitiveValues.add(value);
          },
          validateSchemaValue(schemaId, value, context = {}) {
            return controller.schemaCodecs.decode(String(schemaId), value, context.source || 'package-effect');
          }
        };
        options.outputExecution?.assertEffect();
        try {
          const rawResult = normalized.kind.startsWith('output.')
            ? await (options.outputExecution ? options.outputExecution.dispatch(normalized) : Promise.reject(new portableKv.PulseRuntimeContractError('PULSE_OUTPUT_UNAVAILABLE', 'Generated output requires Node HTTP execution.')))
            : conditional
            ? await portableKv.executeConditionalKv(normalized, adapter.prepareConditionalKv || ((_admitted, kvExecution) => () => adapter.dispatchEffect(normalized, kvExecution)),
                { ...effectExecution, onKvObservation: (event) => controller.trace.push(event) }, options)
            : await raceNativeSignal(options.executionObserver
                ? options.executionObserver.effect(normalized.kind, () => adapter.dispatchEffect(normalized, effectExecution))
                : adapter.dispatchEffect(normalized, effectExecution), options.signal, eventMode);
          options.requestBudget?.check();
          controller.assertPendingEffect(entry.ticket);
          // executeConditionalKv already validates, detaches, freezes and registers
          // redactions using these execution limits. Reuse only that internal
          // result; raw controller callers still use prepareEffectResult.
          let result = conditional ? rawResult : controller.prepareEffectResult(entry.index, rawResult);
          if (entry.effect.fetchErrors === 'collect' || fetchTiming) result = Object.freeze({ ...portableKv.fetchOutcomes.fulfilled(result), ...(fetchTiming ? { elapsedMs: fetchTiming.elapsed(normalized.projection, false, normalized.projection === 'jsonWithStatus' ? result.status : undefined) } : {}) });
          controller.trace.push(Object.freeze(redactValue({ type: 'native-effect-resolved', executionId, invocationId: entry.ticket.invocationId, provider: adapter.id, effectId: normalized.id, kind: normalized.kind, result: privateEffect || entry.effect.kind === 'secret.get' ? '<redacted>' : result && typeof result.toJSON === 'function' ? result.toJSON() : result }, controller.sensitiveValues)));
          resolutionOrder.push(entry.effect.id);
          return { entry, result };
        } catch (error) {
          options.requestBudget?.check();
          if (options.signal?.aborted) throw eventMode ? nativeEventCancelled('Native event execution was cancelled during fetch settlement.') : nativeRequestCancelled(options.signal);
          if (entry.effect.fetchErrors !== 'collect') throw error;
          fetchTiming?.fail();
          const result = Object.freeze({ ...portableKv.fetchOutcomes.rejected(error), ...(fetchTiming ? { elapsedMs: fetchTiming.elapsed(normalized.projection, true) } : {}) });
          resolutionOrder.push(entry.effect.id);
          return { entry, result };
        }
      })), options.signal, eventMode);

      if (eventMode && options.signal && options.signal.aborted) {
        throw nativeEventCancelled('Native event execution was cancelled while suspended.');
      }
      options.requestBudget?.check();
      if (!eventMode && options.signal?.aborted) throw nativeRequestCancelled(options.signal);
      const failures = settled.filter(entry => entry.status === 'rejected');
      const failed = failures.find(entry => !portableKv.isApplicationError(entry.reason)) || failures[0];
      if (failed && continuation.kind === 'effect-collection-v1') {
        const evidence = Object.freeze(settled.flatMap((item, index) => item.status === 'rejected' ? [Object.freeze({
          key: String(index), index, effectId: pending[index].effect.id, kind: pending[index].effect.kind,
          name: typeof item.reason?.name === 'string' ? item.reason.name : typeof item.reason,
          code: typeof item.reason?.code === 'string' ? item.reason.code : undefined
        })] : []));
        let primary = failed.reason instanceof Error ? failed.reason : new Error(String(failed.reason));
        try { Object.defineProperty(primary, 'effectFailures', { configurable: true, value: evidence }); }
        catch (_) {
          primary = new portableKv.PulseRuntimeContractError('PULSE_RUNTIME_PARALLEL_FAILED', 'One or more ctx.parallel effects failed.', { cause: primary });
          Object.defineProperty(primary, 'effectFailures', { value: evidence });
        }
        failed.reason = primary;
      }
      const packageFailure = controller.plan.packages?.application?.effectFailure === 'package-completion';
      if (failed && !packageFailure && (!failures.every(entry => portableKv.isApplicationError(entry.reason))
        || !controller.captureApplicationError(failed.reason))) {
        throw canonicalRuntime.redactRuntimeError(failed.reason, controller.sensitiveValues);
      }
      settled.forEach((item, index) => {
        if (item.status === 'rejected' && packageFailure) controller.setEffectFailure(pending[index].ticket);
        else controller.setEffectResult(pending[index].ticket, item.status === 'fulfilled' ? item.value.result : undefined);
      });
      const previousPc = controller.programCounter();
      activeContinuation.state = 'resumed';
      activeContinuation.states.push('resumed');
      status = controller.resume();
      if (status === runtimeContract.CANONICAL_NATIVE_RUN_STATUS.INVALID_RESUME) {
        throw new CanonicalNativeHostError('Native module rejected a complete effect-result set.', 'PULSE_CANONICAL_NATIVE_INVALID_RESUME', { programCounter: previousPc, errorCode: controller.lastErrorCode() });
      }
      activeContinuation.state = failed ? 'failed' : 'completed';
      activeContinuation.states.push(activeContinuation.state);
      controller.trace.push(Object.freeze(redactValue({ type: 'native-continuation-resumed', executionId, continuationId: continuation.id, invocationId: activeContinuation.invocationId, continuationState }, controller.sensitiveValues)));
      activeContinuation = undefined;
    }

    if (status !== runtimeContract.CANONICAL_NATIVE_RUN_STATUS.COMPLETE) {
      throw new CanonicalNativeHostError('Native module execution failed.', 'PULSE_CANONICAL_NATIVE_EXECUTION_FAILED', { status, errorCode: controller.lastErrorCode(), programCounter: controller.programCounter() });
    }
    if (eventMode) {
      if (options.signal && options.signal.aborted) {
        throw nativeEventCancelled('Native event execution was cancelled before completion.');
      }
      const selection = controller.eventSelection();
      controller.trace.push(Object.freeze(redactValue({ type: 'native-event-execution-completed', executionId, eventStableId: selection.stableId, eventType: selection.type }, controller.sensitiveValues)));
      return Object.freeze({
        kind: 'event',
        ...(controller.resultValue() === undefined ? {} : { result: controller.resultValue() }),
        executionId,
        planHash: controller.plan.planHash,
        wasmSha256: controller.wasmSha256,
        event: selection,
        effectCount,
        resolutionOrder: Object.freeze([...resolutionOrder]),
        continuations: Object.freeze(continuations.map((entry) => Object.freeze({ ...entry, states: Object.freeze([...entry.states]) }))),
        trace: Object.freeze([...controller.trace]),
        valueHandleCount: controller.heap.size(),
        ...(controller.heap.budget ? { memory: controller.heap.budget.snapshot() } : {})
      });
    }
    if (options.signal?.aborted) throw nativeRequestCancelled(options.signal);
    options.requestBudget?.check();
    options.outputExecution?.validateResult(controller.resultValue());
    const response = controller.response();
    responseBodyTransferred = response.bodyStream;
    controller.trace.push(Object.freeze(redactValue({ type: 'native-execution-completed', executionId, provider: adapter.id, status: response.status, bodyClass: response.bodyClass }, controller.sensitiveValues)));
    return Object.freeze({
      status: 'completed',
      version: runtimeContract.CANONICAL_NATIVE_HOST_VERSION,
      abiVersion: runtimeContract.CANONICAL_NATIVE_ABI_VERSION,
      provider: adapter.id,
      providerVersion: adapter.version,
      providerMetadata: adapter.resultMetadata({ ...options, executionId, metadata: controller.plan.canonical, plan: controller.plan }),
      executionId,
      planHash: controller.plan.planHash,
      wasmSha256: controller.wasmSha256,
      response,
      effectCount,
      ...((options.incomingBody || options.outputExecution || controller.plan.callables?.length) ? {guestMemoryBytes:controller.exports.memory.buffer.byteLength} : {}),
      resolutionOrder: Object.freeze([...resolutionOrder]),
      continuations: Object.freeze(continuations.map((entry) => Object.freeze({ ...entry, states: Object.freeze([...entry.states]) }))),
      trace: Object.freeze([...controller.trace]),
      valueHandleCount: controller.heap.size(),
      ...(controller.heap.budget ? { memory: controller.heap.budget.snapshot() } : {})
    });
  } catch (error) {
    executionFailure = canonicalRuntime.redactRuntimeError(error, controller.sensitiveValues);
    if (activeContinuation && activeContinuation.state !== 'completed') {
      activeContinuation.state = 'failed';
      activeContinuation.states.push('failed');
    }
    Object.defineProperty(executionFailure, 'execution', { configurable: true, value: Object.freeze({
      ...(controller.plan.callables?.length ? { guestMemoryBytes: controller.exports.memory.buffer.byteLength,
        valueHandleCount: controller.heap.size(), memory: controller.heap.budget.snapshot() } : {}),
      executionId,
      planHash: controller.plan.planHash,
      trace: Object.freeze([...controller.trace]),
      resolutionOrder: Object.freeze([...resolutionOrder]),
      continuations: Object.freeze(continuations.map((entry) => Object.freeze({ ...entry, states: Object.freeze([...entry.states]) })))
    }) });
    const kind = (options.signal?.aborted || ['PULSE_REQUEST_DEADLINE_EXCEEDED', 'PULSE_REQUEST_CLOCK_INVALID'].includes(error?.code) ? 1 : ['PULSE_BODY_TOO_LARGE', 'PULSE_REQUEST_BODY_TOO_LARGE'].includes(error?.code) ? 2 : error?.code === 'PULSE_REQUEST_BODY_INVALID_UTF8' ? 3 : 0);
    if (!eventMode && kind && controller.plan.packages?.application?.terminalFailure === 'package-http-v1') {
      const pointer = controller.exports.pulse_package_http_failure(kind);
      const response = canonicalRuntime.finalResponse(JSON.parse(decodeManagedAssemblyScriptString(controller.exports.memory, pointer)), controller.context.ctx.req.method);
      if (![400,408,413].includes(response.status) || typeof response.body !== 'string' || Buffer.byteLength(response.body) > 131072) throw new TypeError('Invalid package terminal response');
      return Object.freeze({
        status: 'completed',
        version: runtimeContract.CANONICAL_NATIVE_HOST_VERSION,
        abiVersion: runtimeContract.CANONICAL_NATIVE_ABI_VERSION,
        provider: adapter.id,
        providerVersion: adapter.version,
        providerMetadata: adapter.resultMetadata({ ...options, executionId, metadata: controller.plan.canonical, plan: controller.plan }),
        executionId,
        planHash: controller.plan.planHash,
        wasmSha256: controller.wasmSha256,
        response,
        effectCount,
        ...((options.incomingBody || options.outputExecution || controller.plan.callables?.length) ? { guestMemoryBytes: controller.exports.memory.buffer.byteLength } : {}),
        resolutionOrder: Object.freeze([...resolutionOrder]),
        continuations: Object.freeze(continuations.map((entry) => Object.freeze({ ...entry, states: Object.freeze([...entry.states]) }))),
        trace: Object.freeze([...controller.trace]),
        valueHandleCount: controller.heap.size(),
        ...(controller.heap.budget ? { memory: controller.heap.budget.snapshot() } : {})
      });
    }
    throw executionFailure;
  } finally {
    invocationClosed = true;
    for (const body of ownedResponseBodies) if (body !== responseBodyTransferred) cancelBody(body);
    ownedResponseBodies.clear();
    try { cleanup('controller', () => controller.close()); }
    catch (error) { if (!executionFailure) throw error; }
    finally {
      try {
        const disposal = cleanup('provider', () => adapter.disposeExecution(Object.freeze({ executionId, metadata: controller.plan.canonical, plan: controller.plan, status: executionFailure ? 'failed' : 'completed', error: executionFailure })));
        if (eventMode) await disposal;
        else Promise.resolve(disposal).catch(() => {}); // HTTP completion stays asynchronous; the host observer retains pending/failed disposal ownership.
      } catch (_) {
        if (eventMode && !executionFailure) throw new CanonicalNativeHostError('Native event provider disposal failed.', 'PULSE_CANONICAL_NATIVE_EVENT_DISPOSAL_FAILED');
        // Preserve a primary execution failure.
      }
      if (eventMode && !executionFailure && options.signal?.aborted) throw nativeEventCancelled('Native event execution was cancelled during disposal.');
    }
  }
}

async function executeCanonicalNativeModule(compiled, options = {}) {
  const duration = compiled?.plan?.packages?.application?.requestLimits?.maxDurationMs;
  const budget = portableKv.createRequestBudget(duration === undefined ? options : { ...options, maxDurationMs: Math.min(options.maxDurationMs ?? duration, duration) });
  if (duration !== undefined && !budget.signal.aborted) budget.limitDuration(duration);
  try {
    if (compiled?.plan?.packages?.application?.terminalFailure !== 'package-http-v1') budget.check();
    return await executeCanonicalNativeInvocation(compiled, { ...options, responseSignal: options.signal, requestBudget: budget, signal: budget.signal, deadlineMonotonicMs: budget.deadlineMonotonicMs ?? options.deadlineMonotonicMs, kvClock: budget.deadlineMonotonicMs === undefined ? options.kvClock : budget.clock }, Object.freeze({ plane: 'http' }));
  } finally { if (!options.requestBudget) budget.close(); }
}

function nativeEventFailure(error) {
  const code = error && typeof error.code === 'string' ? error.code : 'PULSE_CANONICAL_NATIVE_EVENT_FAILED';
  const category = code === 'PULSE_CANONICAL_NATIVE_EVENT_HANDLER_NOT_FOUND'
    ? 'handler-not-found'
    : code === 'PULSE_CANONICAL_NATIVE_EVENT_CANCELLED'
      ? 'cancelled'
    : code === 'PULSE_CANONICAL_NATIVE_EVENT_DISPOSAL_FAILED'
      ? 'disposal-failed'
    : code === 'PULSE_CANONICAL_NATIVE_EVENT_SCHEMA_MISMATCH'
      ? 'schema-mismatch'
      : code.startsWith('PULSE_SCHEMA_')
        ? 'schema-validation-failed'
        : code.startsWith('PULSEWASM_EVENTS_')
          ? 'invalid-frame'
          : code === 'PULSE_CANONICAL_NATIVE_EVENT_RESULT_INVALID'
            ? 'completion-invalid'
            : 'handler-failed';
  return Object.freeze({
    category,
    name: String(error && error.name || 'Error').slice(0, 256),
    code: String(code).slice(0, 256),
    message: String(error && error.message || 'Native event execution failed.').slice(0, eventContract.EVENT_DEFAULT_LIMITS.maxErrorBytes)
  });
}

async function executeCanonicalNativeEvent(compiled, frame, options = {}) {
  try {
    const evidence = await executeCanonicalNativeInvocation(compiled, options, Object.freeze({ plane: 'event', frame }));
    if (typeof options.onEventExecutionEvidence === 'function') options.onEventExecutionEvidence(evidence);
    return eventContract.normalizeEventExecutionResult({
      version: eventContract.EVENT_EXECUTION_RESULT_VERSION,
      status: eventContract.EVENT_EXECUTION_STATUS.COMPLETED,
      ...(Object.prototype.hasOwnProperty.call(evidence, 'result') ? { result: evidence.result } : {})
    }, options.eventLimits);
  } catch (error) {
    const evidence = error && error.execution;
    if (evidence && typeof options.onEventExecutionEvidence === 'function') options.onEventExecutionEvidence(evidence);
    return eventContract.normalizeEventExecutionResult({
      version: eventContract.EVENT_EXECUTION_RESULT_VERSION,
      status: eventContract.EVENT_EXECUTION_STATUS.FAILED,
      error: nativeEventFailure(error)
    }, options.eventLimits);
  }
}

module.exports = Object.freeze({
  CANONICAL_NATIVE_HOST_VERSION: runtimeContract.CANONICAL_NATIVE_HOST_VERSION,
  CANONICAL_NATIVE_ABI_VERSION: runtimeContract.CANONICAL_NATIVE_ABI_VERSION,
  CANONICAL_NATIVE_RUN_STATUS: runtimeContract.CANONICAL_NATIVE_RUN_STATUS,
  CANONICAL_NATIVE_ERROR_CODES: runtimeContract.CANONICAL_NATIVE_ERROR_CODES,
  CanonicalNativeHostError,
  ValueHeap,
  createSchemaCodecs,
  createNativeGuestSourceCryptoVerifier,
  instantiateCanonicalNativeModule,
  executeCanonicalNativeModule,
  executeCanonicalNativeEvent,
  decodeAssemblyScriptString,
  redactValue
});
