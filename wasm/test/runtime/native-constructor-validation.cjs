'use strict';
const assert = require('node:assert/strict');
const { instantiateCanonicalNativeModule, executeCanonicalNativeModule } = require('../../packages/host-runtime/src/runtime/canonical-native-host.js');

module.exports = async function assertConstructorValidation(compiled) {
  const expected = (await executeCanonicalNativeModule(compiled)).response;
  const originalValidate = WebAssembly.validate;
  // Compilation is complete: the production execution path must rely on the
  // constructor, including when a caller mutates a previously accepted Buffer.
  WebAssembly.validate = () => { throw new Error('Redundant explicit validation'); };
  try {
    const first = instantiateCanonicalNativeModule(compiled);
    let second;
    try {
      second = instantiateCanonicalNativeModule(compiled);
      assert.notEqual(first.module, second.module);
      assert.notEqual(first.instance, second.instance);
      assert.notEqual(first.exports.memory, second.exports.memory);
    } finally { first.close(); second?.close(); }
    const invalid = error => {
      assert.equal(error.name, 'CanonicalNativeHostError');
      assert.equal(error.code, 'PULSE_CANONICAL_NATIVE_WASM_INVALID');
      assert.equal(error.message, 'Canonical native Wasm validation failed.');
      assert.deepEqual(error.detail, {});
      return true;
    };
    for (const wasm of [Buffer.alloc(0), Buffer.from([0, 1, 2]), compiled.wasm.subarray(0, compiled.wasm.length - 1)]) {
      assert.throws(() => instantiateCanonicalNativeModule({ ...compiled, wasm }, {
        get providerAdapter() { assert.fail('Invalid Wasm reached provider preparation'); }
      }), invalid);
    }
    const oldByte = compiled.wasm[0]; compiled.wasm[0] = 255;
    try { assert.throws(() => instantiateCanonicalNativeModule(compiled), invalid); }
    finally { compiled.wasm[0] = oldByte; }
    assert.deepEqual((await executeCanonicalNativeModule(compiled)).response, expected);
    assert.throws(() => instantiateCanonicalNativeModule({ ...compiled, wasm: Buffer.from([0,97,115,109,1,0,0,0]) }), { code: 'PULSE_CANONICAL_NATIVE_ABI_EXPORT_MISMATCH' });
    assert.throws(() => instantiateCanonicalNativeModule(compiled, { plan: { ...compiled.plan, planHash: 'different' } }), { code: 'PULSE_CANONICAL_NATIVE_PLAN_HASH_MISMATCH' });
    const raw = instantiateCanonicalNativeModule(compiled.wasm, { plan: compiled.plan }); raw.close();
    assert.throws(() => instantiateCanonicalNativeModule({ ...compiled, wasm: new Uint8Array(compiled.wasm) }), TypeError);
    const Original = WebAssembly.Module, failure = new RangeError('allocation sentinel');
    WebAssembly.Module = new Proxy(Original, { construct() { throw failure; } });
    try { assert.throws(() => instantiateCanonicalNativeModule(compiled), error => error === failure); }
    finally { WebAssembly.Module = Original; }
  } finally { WebAssembly.validate = originalValidate; }
  console.log('ok - production constructor validation: unchanged diagnostics, mutable bytes, raw Buffer, ABI/hash rejection, fresh instances/memory and allocation error propagation');
};
