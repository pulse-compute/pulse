'use strict';
// Experimental, compiler-input copies only. No mutation of installed packages.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const sha = input => createHash('sha256').update(input).digest('hex');

function once(source, before, after) {
  assert.equal(source.split(before).length, 2, 'expected one occurrence of ' + before.slice(0, 64));
  return source.replace(before, () => after);
}

// ChainSafe/ssz 5681f3311e0b0ca55aac1d51fdd999af042c5fbf, packages/as-sha256 (Apache-2.0).
function upstream(directory) {
  function pinned(file, digest) {
    const text = fs.readFileSync(path.join(directory, 'assembly', file), 'utf8');
    assert.equal(sha(text), digest, file);
    return text;
  }
  const common = pinned('common.ts', '3eebe421acaafb2300bba2959e16d9b40597f9448bc2f675dee8a78c0b27ae0a');
  const constants = pinned('utils/const.ts', '1fe2b97f1f86edbb1a7038e07da13c984b2d36f9a4a91d5d858ff163d50031e6');
  return {common, constants};
}

// Keep the pinned scalar round functions. Move the registers to stack locals,
// isolate state and scratch per call and wipe their storage on normal return.
// Only one update is made. No incremental or specialized batch entry point.
function scoped(common) {
  function part(start, end) {
    const a = common.indexOf(start), b = common.indexOf(end, a);
    assert(a >= 0 && b > a);
    return common.slice(a, b);
  }
  const registers = part('var a:', '// 16 32bit').trim();
  const block = once(part('function hashBlocks(', 'function hashPreCompW('),
    'function hashBlocks(wPtr: usize, mPtr: usize, step: i32): void {',
    'hashBlocks(wPtr: usize, mPtr: usize, step: i32): void {\n' + registers);
  const methods = part('export function init()', 'export function digest(')
    .replaceAll('export function ', '').replaceAll('hashBlocks(', 'this.hashBlocks(')
    .replace(/\b(mPtr|wPtr)\b/g, 'this.$1');
  const members = (block + methods).replace(/\b(H[0-7]|mLength|bytesHashed)\b/g, 'this.$1');
  const words = Array.from({length:8}, (_, i) => 'H' + i + ': u32 = 0;').join('\n');
  return `import {K} from "./utils/const";
const kPtr = K.dataStart;
${part('@inline\nfunction load32(', '/**\n * Expand message')}
@unmanaged
class OneShot {
  ${words}
  mLength: i32 = 0;
  bytesHashed: i32 = 0;
  mPtr: usize = 0;
  wPtr: usize = 0;
  ${members}
}
export function calculate(p: usize, n: i32, out: usize): void {
  const bytes = <i32>offsetof<OneShot>() + 64 + 256;
  const scratch = new ArrayBuffer(bytes);
  const base = changetype<usize>(scratch);
  const state = changetype<OneShot>(base);
  state.mPtr = base + offsetof<OneShot>();
  state.wPtr = state.mPtr + 64;
  state.init();
  state.update(p, n);
  state.final(out);
  memory.fill(base, 0, bytes);
}
`;
}

function variant(source, name, common) {
  if (name === 'stock') return {source};
  // Keep the input checks, result copy and wipe. Only redirect this ABI.
  const start = source.indexOf('export function pulse_crypto_sha256_bytes_v1(');
  assert(start > 0);
  const old = 'const digest = __pulse_crypto_sha256_memory(<usize><u32>dataPointer, dataLength)';
  const replace = replacement => source.slice(0, start) + once(source.slice(start), old, replacement);
  if (name === 'blocks') {
    const extra = `  updateOneShot(p: usize, n: i32): void {
    while (n >= 64) {
      memory.copy(changetype<usize>(this.block), p, 64)
      this.transform()
      this.totalBytes += 64
      p += 64
      n -= 64
    }
    this.updateMemory(p, n)
  }
`;
    const changed = replace(`const sha = new __PulseCryptoSha256()
  sha.updateOneShot(<usize><u32>dataPointer, dataLength)
  const digest = sha.finish()`);
    const mark = '  updateMemory(pointer: usize, length: i32): void {';
    return {source:once(changed, mark, extra + mark)};
  }
  assert(['scalar','scoped'].includes(name));
  const scalar = name === 'scoped' ? scoped(common) : common + `
export function calculate(p: usize, n: i32, out: usize): void {
  init();
  update(p, n);
  final(out);
}
`;
  return {scalar, source:'import {calculate as benchmarkDigest} from "./scalar";\n' +
    replace(`const digest = new StaticArray<u8>(32)
  benchmarkDigest(<usize><u32>dataPointer, dataLength, changetype<usize>(digest))`)};
}

// In a separate module, prepare 1 MiB before the guest clock. The client
// still pays preparation, dispatch and response work. Keep timing exports
// and host clock imports out of the builds used for public-route comparison.
function probe(source) {
  const call = 'const code = pulse_crypto_sha256_bytes_v1(data.dataStart, data.length, digest.dataStart, 32)';
  const result = 'const digest = __pulse_crypto_digest_text(text.kind == PULSE_VALUE_STRING ? text.text : null)';
  const patched = once(source, call, `const begin = benchNow()
  ${call}
  hashNs = benchNow() - begin`);
  return once(patched, result, `const digest = measured(text.text)`) + `
let hashNs: i64 = 0;
const timerCell = new StaticArray<i64>(1);
function benchNow(): i64 {
  if (wasi_snapshot_preview1_clock_time_get(1, 1, changetype<usize>(timerCell)) != 0) unreachable();
  return unchecked(timerCell[0]);
}
function measured(input: string): __PulseTextDigestResult {
  const size = 1048576;
  const raw = input == "bytes";
  const data = new Uint8Array(raw ? size : 0);
  if (raw) data.fill(97);
  const text = input == "text" ? "a".repeat(size) : input;
  const out = new Uint8Array(32);
  const start = benchNow();
  let result: __PulseTextDigestResult;
  if (raw) {
    if (pulse_crypto_sha256_bytes_v1(data.dataStart, size, out.dataStart, 32) != 1) unreachable();
    hashNs = benchNow() - start;
    result = new __PulseTextDigestResult();
    result.status = "ok";
    result.byteLength = size;
    const alphabet = "0123456789abcdef";
    for (let i = 0; i < 32; i++) result.sha256 += alphabet.charAt(out[i] >> 4) + alphabet.charAt(out[i] & 15);
    out.fill(0);
  } else result = __pulse_crypto_digest_text(text);
  const elapsed = benchNow() - start;
  result.sha256 += "," + hashNs.toString() + "," + elapsed.toString();
  return result;
}
`;
}

module.exports = {upstream, variant, probe, sha};
