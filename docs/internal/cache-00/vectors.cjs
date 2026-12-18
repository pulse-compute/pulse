'use strict';

// Standalone fixture oracle for CACHE-02. No dependency on a candidate package.
// Export the inputs and literal expectations so a future driver can replay them.
const assert = require('node:assert/strict');
const prefix = 'pulse:ct1:';
const fields = ['px', 'acme', 'arc', 'se', 'overview', 'r1', 'v1', 'identity'];
const key = fields.join(':');
const atLimit = key + 'x'.repeat(128 - Buffer.byteLength(prefix + key));
const split = Buffer.from('x'.repeat(4092) + '🌐');
const hit = text => ({ status: 'hit', text });
const error = code => ({ status: 'error', code, outcome: 'not-written' });
const bypass = { status: 'bypass', reason: 'too-large' };
const vectors = {
  key: [
    [key, 'pulse:ct1:px:acme:arc:se:overview:r1:v1:identity'],
    [atLimit, prefix + atLimit], [atLimit + 'x', 'key'],
    ['', 'key'], [key + ':extra', 'key'], [key.replace('acme', ''), 'key'],
    [key.replace('se', 's%3Ae'), 'key'], [key + '\n', 'key'],
    [key + '\0', 'key'], [key + 'é', 'key']
  ],
  ttlSeconds: [
    [1, 1000000000n], [2, 2000000000n], [300, 300000000000n],
    [0, 'ttl'], [-1, 'ttl'], [301, 'ttl'], [1.5, 'ttl'],
    ['2', 'ttl'], [undefined, 'ttl'], [NaN, 'ttl'], [Infinity, 'ttl']
  ],
  fill: [
    ['', 0], ['\uFEFF\0', 4], ['a'.repeat(4096), 4096],
    ['🌐'.repeat(1024), 4096], ['a'.repeat(4097), 'too-large'],
    ['🌐'.repeat(1024) + 'a', 'too-large'], ['\uD800', 'utf8'], ['\uDC00', 'utf8']
  ],
  read: [
    [[], 0, hit('')], [[Buffer.from('read')], 4, hit('read')], [[Buffer.from('\uFEFF\0')], 4, hit('\uFEFF\0')],
    [[split.subarray(0, 4094), split.subarray(4094)], 4096, hit('x'.repeat(4092) + '🌐')],
    [[split, Buffer.from('!')], undefined, bypass],
    [[Buffer.from([0xc0, 0x80])], 2, error('utf8')], [[split.subarray(0, 4095)], 4095, error('utf8')],
    [[Buffer.from('a')], 2, error('read')], [[Buffer.from('ab')], 1, error('read')],
    [Array(63).fill(Buffer.from('a')), 63, hit('a'.repeat(63))],
    [Array(64).fill(Buffer.from('a')), 64, error('budget')]
  ]
};

function wire(raw) {
  const parts = raw.split(':');
  if (parts.length !== 8 || parts.some(x => !x || /[^A-Za-z0-9._-]/.test(x))) return 'key';
  return Buffer.byteLength(prefix + raw) <= 128 ? prefix + raw : 'key';
}

function check() {
  for (const [input, expected] of vectors.key) assert.equal(wire(input), expected);
  const variants = fields.map((_, i) => wire(fields.with(i, fields[i] + '2').join(':')));
  assert(!variants.includes('key'));
  assert.equal(new Set([wire(key), ...variants]).size, 9);
  for (const [n, expected] of vectors.ttlSeconds) {
    const valid = Number.isInteger(n) && n >= 1 && n <= 300;
    assert.equal(valid ? BigInt(n) * 1000000000n : 'ttl', expected);
  }
  for (const [text, expected] of vectors.fill) {
    const bytes = Buffer.byteLength(text);
    assert.equal(!text.isWellFormed() ? 'utf8' : bytes > 4096 ? 'too-large' : bytes, expected);
  }
  for (const [chunks, knownLength, expected] of vectors.read) {
    // Each vector has an implicit final EOF read. The cap includes that read.
    const bytes = Buffer.concat(chunks);
    let result;
    if (chunks.length + 1 > 64) result = error('budget');
    else if (bytes.length > 4096) result = bypass;
    else if (knownLength !== undefined && bytes.length !== knownLength) result = error('read');
    else {
      try { result = hit(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)); }
      catch (err) { assert.equal(err.code, 'ERR_ENCODING_INVALID_ENCODED_DATA'); result = error('utf8'); }
    }
    assert.deepEqual(result, expected);
  }
  console.log('CACHE-00 reference vectors passed', Object.fromEntries(
    Object.entries(vectors).map(([name, rows]) => [name, rows.length])));
}

if (require.main === module) check();
module.exports = vectors;
