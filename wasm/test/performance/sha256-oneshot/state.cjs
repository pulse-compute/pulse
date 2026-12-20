'use strict';
// Separate instrumented modules inspect only their own declared scratch on
// normal return. No inspection hooks are present in the timing builds.
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');
const {variant, upstream, sha} = require('./variants.cjs');

function inspect(root, checkout) {
  const {common, constants} = upstream(checkout);
  const original = fs.readFileSync(path.join(root,'out/src/main.as.ts'),'utf8');
  const info = JSON.parse(fs.readFileSync(path.join(root,'builds.json'),'utf8'));
  assert.equal(sha(original),info.source);
  const dir = fs.mkdtempSync(path.join(root,'inspect-'));
  try {
    fs.mkdirSync(path.join(dir,'utils'));
    fs.writeFileSync(path.join(dir,'utils/const.ts'),constants);
    const results = {};
    for (const name of ['scalar','scoped']) {
      const {scalar} = variant(original,name,common);
      const observed = name === 'scoped'
        ? scalar.replace('memory.fill(base, 0, bytes);', `width = bytes;
  before = occupied(base, bytes);
  memory.fill(base, 0, bytes);
  after = occupied(base, bytes);`)
        : scalar.replace('final(out);', `final(out);
  width = 64 + W.byteLength;
  after = occupied(mPtr, 64) | occupied(wPtr, W.byteLength);`);
      assert.notEqual(observed,scalar);
      fs.writeFileSync(path.join(dir,'test.ts'), observed + `
let before: i32 = -1, after: i32 = -1, width: i32 = 0;
function occupied(p: usize, n: i32): i32 {
  let value: i32 = 0;
  for (let i=0; i<n; ++i) value |= load<u8>(p+i);
  return value == 0 ? 0 : 1;
}
export function audit(n: i32): usize {
  const data = new Uint8Array(n);
  data.fill(97);
  const out = new Uint8Array(32);
  calculate(data.dataStart, n, out.dataStart);
  return out.dataStart;
}
export function size(): i32 { return width; }
export function prior(): i32 { return before; }
export function remaining(): i32 { return after; }
`);
      const asc = path.join(root,'node_modules/assemblyscript/bin/asc.js');
      execFileSync(process.execPath,[asc,'test.ts','--runtime','stub','--noAssert','--optimize',
        '--optimizeLevel','3','--shrinkLevel','2','--outFile','test.wasm'],{cwd:dir});
      const wasm = fs.readFileSync(path.join(dir,'test.wasm'));
      const api = new WebAssembly.Instance(new WebAssembly.Module(wasm),{env:{abort(){assert.fail('abort');}}}).exports;
      const lengths = [0,55,56,63,64,65,131072,1048576,95];
      for (const n of lengths) {
        const out = api.audit(n);
        assert.equal(Buffer.from(api.memory.buffer,out,32).toString('hex'),sha(Buffer.alloc(n,97)));
        if (name === 'scoped') assert.equal(api.prior(),1);
        assert.equal(api.remaining(),name === 'scoped'?0:1);
      }
      results[name] = {wasm:sha(wasm),lengths,bytesInspected:api.size(),zeroOnReturn:!api.remaining()};
    }
    return results;
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
if (require.main === module) console.log(JSON.stringify(inspect(...process.argv.slice(2).map(p=>path.resolve(p))),null,2));
