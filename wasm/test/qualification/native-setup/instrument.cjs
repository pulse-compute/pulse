'use strict';
// Child-only experiment. Exact source guards prevent silently measuring a different path.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
module.exports = function install(mode) {
  assert.ok(['baseline', 'profile', 'constructor', 'constructor-profile', 'reuse', 'reuse-profile'].includes(mode));
  let metrics = {};
  const instances = new WeakSet(), memories = new WeakSet();
  globalThis.__pulseSetupMeasure = (name, work) => {
    const measured = mode.includes('profile'), start = measured ? performance.now() : 0;
    const value = work();
    const row = metrics[name] ||= { count: 0, ms: 0 };
    row.count++; if (measured) row.ms += performance.now() - start;
    if (name === 'instance') {
      assert.ok(!instances.has(value), 'guest instance reused'); instances.add(value);
      const memory = value.exports.memory;
      assert.ok(memory instanceof WebAssembly.Memory);
      assert.ok(!memories.has(memory), 'guest memory reused'); memories.add(memory);
    }
    return value;
  };
  const providerRequire = Module.createRequire(require.resolve('@pulse-compute/provider-node/server'));
  const target = providerRequire.resolve('@pulse-compute/wasm-host-runtime/runtime/canonical-native-host');
  assert.ok(!require.cache[target], 'install before loading the Native host');
  const original = Module._extensions['.js'];
  Module._extensions['.js'] = (module, filename) => {
    if (filename !== target) return original(module, filename);
    let source = fs.readFileSync(filename, 'utf8');
    const replace = (before, after) => { assert.equal(source.split(before).length, 2, 'source guard: ' + before); source = source.replace(before, after); };
    // Reconstruct the historical explicit-validation baseline in this child only.
    // Exact guards keep old comparisons reproducible after the production change.
    replace(`  // Module construction validates these invocation-owned bytes. Do not repeat
  // that pass or cache mutable caller input across invocations.
  let module;
  try { module = new WebAssembly.Module(wasm); }
  catch (error) {
    if (!(error instanceof WebAssembly.CompileError)) throw error;
    throw new CanonicalNativeHostError('Canonical native Wasm validation failed.', 'PULSE_CANONICAL_NATIVE_WASM_INVALID');
  }`, `  if (!WebAssembly.validate(wasm)) throw new CanonicalNativeHostError('Canonical native Wasm validation failed.', 'PULSE_CANONICAL_NATIVE_WASM_INVALID');
  const module = new WebAssembly.Module(wasm);`);
    const reuse = mode.startsWith('reuse'), constructor = mode.startsWith('constructor');
    if (mode !== 'baseline') {
      const before = `  if (!WebAssembly.validate(wasm)) throw new CanonicalNativeHostError('Canonical native Wasm validation failed.', 'PULSE_CANONICAL_NATIVE_WASM_INVALID');
  const module = new WebAssembly.Module(wasm);
  const moduleShape = validateNativeModule(module, plan);`;
      const setup = `  if (!globalThis.__pulseSetupMeasure('validate', () => WebAssembly.validate(wasm))) throw new CanonicalNativeHostError('Canonical native Wasm validation failed.', 'PULSE_CANONICAL_NATIVE_WASM_INVALID');
  const module = globalThis.__pulseSetupMeasure('module', () => new WebAssembly.Module(wasm));
  const moduleShape = globalThis.__pulseSetupMeasure('abi', () => validateNativeModule(module, plan));
  const wasmHash = globalThis.__pulseSetupMeasure('hash', () => sha256(wasm));`;
      if (constructor) {
        const measured = mode.includes('profile');
        replace(before, `  let module;
  try { module = ${measured ? "globalThis.__pulseSetupMeasure('module', () => new WebAssembly.Module(wasm))" : 'new WebAssembly.Module(wasm)'}; }
  catch (error) {
    if (!(error instanceof WebAssembly.CompileError)) throw error;
    throw new CanonicalNativeHostError('Canonical native Wasm validation failed.', 'PULSE_CANONICAL_NATIVE_WASM_INVALID');
  }
  const moduleShape = ${measured ? "globalThis.__pulseSetupMeasure('abi', () => validateNativeModule(module, plan))" : 'validateNativeModule(module, plan)'};
  const wasmHash = ${measured ? "globalThis.__pulseSetupMeasure('hash', () => sha256(wasm))" : 'sha256(wasm)'};`);
      } else if (reuse) {
        // The experiment admits only this loader's stable compiled-object/plan pair.
        replace("'use strict';", "'use strict';\nconst __setupCache = new WeakMap();");
        replace(before, `  let prepared = __setupCache.get(compiled);
  if (!prepared) {\n${setup}\n    prepared = { module, moduleShape, wasmHash, plan, wasm }; __setupCache.set(compiled, prepared); }
  if (prepared.plan !== plan || prepared.wasm !== wasm) throw Error('Experimental prepared identity changed');
  const { module, moduleShape, wasmHash } = prepared;`);
      } else replace(before, setup);
      replace('wasmSha256: sha256(wasm)', 'wasmSha256: wasmHash');
      if (mode.includes('profile')) replace('instance = new WebAssembly.Instance(module, { pulse_host: pulseHost, env });', "instance = globalThis.__pulseSetupMeasure('instance', () => new WebAssembly.Instance(module, { pulse_host: pulseHost, env }));");
    }
    module._compile(source, filename);
  };
  return { snapshot: () => structuredClone(metrics), reset() { metrics = {}; } };
};
