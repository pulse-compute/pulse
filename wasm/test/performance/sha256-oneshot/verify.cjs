'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {sha} = require('./variants.cjs');
const {moduleInfo} = require('./build.cjs');
const native = ['stock','blocks','scalar','scoped'];
const limit = 2097152;
const lengths = [0,1,2,3,4,7,8,15,16,31,32,33,54,55,56,57,63,64,65,95,100,119,120,127,128,
  129,194,457,511,512,513,4096,65536,131072,1048576,limit-1,limit];

// Reuse a single instance for all calls, with separate input and output
// reservations above the initial heap. No backend or clock calls are needed.
function check(file) {
  const mod = new WebAssembly.Module(fs.readFileSync(file));
  const imports = {};
  for (const {module, name} of WebAssembly.Module.imports(mod)) {
    (imports[module] ??= {})[name] = () => assert.fail('unexpected host call');
  }
  const {memory, pulse_crypto_sha256_bytes_v1: digest} = new WebAssembly.Instance(mod, imports).exports;
  const input = memory.buffer.byteLength + 1048576;
  const output = input + limit + 64;
  memory.grow(50);
  const bytes = Buffer.alloc(limit);
  for (let i=0; i<limit; ++i) bytes[i] = (i*31 + (i>>>8)) & 255;
  const view = () => Buffer.from(memory.buffer);
  bytes.copy(view(), input);
  const valid = [...lengths, ...lengths.slice(0, 26).reverse(), 65, 0, 65];
  for (const n of valid) {
    view().fill(0xa5, output-1, output+33);
    assert.equal(digest(input,n,output,32), 1);
    assert.equal(view().subarray(output,output+32).toString('hex'), sha(bytes.subarray(0,n)));
    assert.equal(view()[output-1], 0xa5);
    assert.equal(view()[output+32], 0xa5);
  }
  assert(view().subarray(input,input+limit).equals(bytes));
  const end = memory.buffer.byteLength;
  const invalid = [[input,-1,output,32],[input,limit+1,output,32],[input,1,output,31],
    [-1,1,output,32],[input,1,-1,32],[end-1,2,output,32],[input,1,end-1,32]];
  for (const args of invalid) assert.equal(digest(...args), -2);
  assert.equal(digest(input, 57, output, 32), 1);
  assert.equal(view().subarray(output,output+32).toString('hex'),sha(bytes.subarray(0,57)));
  return {distinctLengths:lengths.length, successfulCalls:valid.length+1, invalidCalls:invalid.length};
}

function verify(root) {
  const info = JSON.parse(fs.readFileSync(path.join(root,'builds.json'),'utf8'));
  const results = {};
  for (const [name, expected] of Object.entries(info.builds)) {
    const file = path.join(root,name+'.wasm');
    assert.deepEqual(moduleInfo(file), expected);
    if (native.includes(name)) results[name] = check(file);
  }
  assert.deepEqual(Object.keys(results), native);
  return results;
}
module.exports = {native, verify};
if (require.main === module) console.log(verify(path.resolve(process.argv[2])));
