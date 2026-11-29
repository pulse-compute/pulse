'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
require('./instrument.cjs')('constructor');
const { compileCanonicalSource } = require('../../../packages/compiler/src/canonical-api-compiler');
const { buildCanonicalNativePlan } = require('../../../packages/compiler/src/canonical-native-plan');
const { compileCanonicalNativePlan } = require('../../../packages/compiler/src/canonical-native-compiler');
const { instantiateCanonicalNativeModule, executeCanonicalNativeModule } = require('../../../packages/host-runtime/src/runtime/canonical-native-host');
(async () => {
  const compiled = compileCanonicalNativePlan(buildCanonicalNativePlan(compileCanonicalSource(
    `export default async function handler(ctx){return ctx.text('isolated')}`, { requireAsync: true, strict: false })),
    { cwd: path.resolve(__dirname, '../../../..'), emitWat: false });
  assert.equal((await executeCanonicalNativeModule(compiled)).response.body, 'isolated');
  const first = instantiateCanonicalNativeModule(compiled), second = instantiateCanonicalNativeModule(compiled);
  try { assert.notEqual(first.module, second.module); assert.notEqual(first.instance, second.instance); assert.notEqual(first.exports.memory, second.exports.memory); }
  finally { first.close(); second.close(); }
  const invalid = { code: 'PULSE_CANONICAL_NATIVE_WASM_INVALID' };
  assert.throws(() => instantiateCanonicalNativeModule({ ...compiled, wasm: Buffer.from([0,1,2]) }), invalid);
  const oldByte = compiled.wasm[0]; compiled.wasm[0] = 255;
  try { assert.throws(() => instantiateCanonicalNativeModule(compiled), invalid); }
  finally { compiled.wasm[0] = oldByte; }
  assert.equal((await executeCanonicalNativeModule(compiled)).response.body, 'isolated');
  assert.throws(() => instantiateCanonicalNativeModule({ ...compiled, wasm: Buffer.from([0,97,115,109,1,0,0,0]) }), { code: 'PULSE_CANONICAL_NATIVE_ABI_EXPORT_MISMATCH' });
  assert.throws(() => instantiateCanonicalNativeModule(compiled, { plan: { ...compiled.plan, planHash: 'different' } }), { code: 'PULSE_CANONICAL_NATIVE_PLAN_HASH_MISMATCH' });
  const raw = instantiateCanonicalNativeModule(compiled.wasm, { plan: compiled.plan }); raw.close();
  const Original = WebAssembly.Module, failure = new RangeError('allocation sentinel');
  WebAssembly.Module = new Proxy(Original, { construct() { throw failure; } });
  try { assert.throws(() => instantiateCanonicalNativeModule(compiled), error => error === failure); }
  finally { WebAssembly.Module = Original; }
  console.log('ok - constructor validation: fresh modules/instances/memory, invalid bytes, changed mutable input, restored bytes, missing ABI, plan mismatch, raw-buffer API and non-CompileError propagation');
})().catch(error => { console.error(error); process.exitCode=1; });
