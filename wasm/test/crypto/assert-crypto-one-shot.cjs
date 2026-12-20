'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const limit = 2 * 1024 * 1024;
const hash = data => createHash('sha256').update(data).digest();

// Keep deliberately unaligned input and output well above the guest heap.
// Exercise a single instance, even after errors and between streaming updates.
function checkOneShot(api) {
  const { memory, pulse_crypto_sha256_bytes_v1: digest } = api;
  assert.equal(api.testSchedule, undefined);
  const input = memory.buffer.byteLength + 1024 * 1024 + 3;
  const output = input + limit + 10;
  memory.grow(50);
  const view = () => Buffer.from(memory.buffer);
  const bytes = Buffer.alloc(limit);
  for (let i = 0; i < limit; ++i) bytes[i] = (i * 31 + (i >>> 8)) & 255;
  bytes.copy(view(), input);

  function check(length) {
    view().fill(0x5a, output - 1, output + 33);
    assert.equal(digest(input, length, output, 32), 1);
    assert.deepEqual(view().subarray(output, output + 32), hash(bytes.subarray(0, length)), 'length ' + length);
    assert.equal(view()[output - 1], 0x5a);
    assert.equal(view()[output + 32], 0x5a);
  }

  // Every tail on zero, one and two complete blocks, then larger boundaries.
  for (let length = 0; length < 192; ++length) check(length);
  for (const n of [457, 511, 512, 513, 65535, 65536, 65537, 1048575, 1048576, 1048577, limit - 1, limit, 0]) check(n);
  assert.deepEqual(view().subarray(input, input + limit), bytes);

  const frame = api.pulse_crypto_bytes_frame_v1();
  assert.equal(api.pulse_crypto_digest_init_v2(), 1);
  bytes.copy(view(), frame + 8192, 0, 55);
  assert.equal(api.pulse_crypto_digest_update_v2(55), 1);
  check(56);
  const end = memory.buffer.byteLength;
  const invalid = [
    [-1, 0, output, 32], [input, -1, output, 32], [input, limit + 1, output, 32],
    [end - 1, 2, output, 32], [0x7fffffff, 64, output, 32],
    [input, 1, -1, 32], [input, 1, end - 31, 32],
    ...[-1, 0, 31, 33].map(n => [input, 1, output, n])
  ];
  view().fill(0x5a, output - 1, end);
  for (const args of invalid) {
    assert.equal(digest(...args), -2);
    assert(view().subarray(output - 1, end).every(b => b === 0x5a));
  }
  check(57);
  bytes.copy(view(), frame + 8192, 55, 129);
  assert.equal(api.pulse_crypto_digest_update_v2(74), 1);
  assert.equal(api.pulse_crypto_digest_final_v2(), 1);
  assert.deepEqual(view().subarray(frame + 73728, frame + 73760), hash(bytes.subarray(0, 129)));
  api.pulse_crypto_digest_clear_v2();
  assert(view().subarray(frame, frame + 73760).every(b => b === 0));

  // Output may alias input. Also vary data at a constant length on reuse.
  for (const offset of [0, 1, 65]) {
    const expected = hash(view().subarray(input, input + 97));
    assert.equal(digest(input, 97, input + offset, 32), 1);
    assert.deepEqual(view().subarray(input + offset, input + offset + 32), expected);
  }
}

// Compile a private diagnostic copy. Observe the actual per-call schedule
// without adding any hooks, imports or exports to the package.
function checkSchedule(source) {
  const marker = 'const schedule = new StaticArray<u32>(64)';
  assert.equal(source.split(marker).length, 2);
  const observed = source.replace(marker, marker + '\n  observedSchedule = changetype<usize>(schedule)') + `
let observedSchedule: usize = 0
export function testSchedule(): usize { return observedSchedule }
`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-sha256-'));
  try {
    fs.writeFileSync(path.join(dir, 'guest.ts'), observed);
    execFileSync(process.execPath, [require.resolve('assemblyscript/bin/asc.js'), 'guest.ts',
      '--runtime', 'stub', '--noAssert', '--optimize', '--optimizeLevel', '3', '--shrinkLevel', '2',
      '--outFile', 'guest.wasm'], { cwd: dir });
    const mod = new WebAssembly.Module(fs.readFileSync(path.join(dir, 'guest.wasm')));
    const { memory, testSchedule, pulse_crypto_sha256_bytes_v1: digest } =
      new WebAssembly.Instance(mod, { env: { abort() { assert.fail('guest abort'); } } }).exports;
    const input = memory.buffer.byteLength + 65536;
    const output = input + limit;
    memory.grow(34);
    Buffer.from(memory.buffer).fill(0xa7, input, output);
    let previous = 0;
    for (const n of [0, 55, 56, 63, 64, 65, 65536, limit, 95]) {
      assert.equal(digest(input, n, output, 31), -2);
      assert.equal(testSchedule(), previous, 'reject before allocating scratch');
      assert.equal(digest(input, n, output, 32), 1);
      const p = testSchedule();
      assert(p > previous && p + 256 <= input, 'fresh schedule under the stub allocator');
      assert.deepEqual(Buffer.from(memory.buffer, p, 256), Buffer.alloc(256), 'clear the entire schedule');
      assert.deepEqual(Buffer.from(memory.buffer, output, 32), hash(Buffer.from(memory.buffer, input, n)));
      previous = p;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { checkOneShot, checkSchedule };
