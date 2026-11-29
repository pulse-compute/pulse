'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const ids = ['baseline', 'mac', 'schema', 'consumer'];
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function load(directory) {
  const root = path.resolve(directory), bytes = fs.readFileSync(path.join(root, 'installed.json'));
  const receipt = JSON.parse(bytes);
  assert.equal(receipt.version, 'pulse.native-composition-reality.v1');
  assert.equal(receipt.status, 'built');
  assert.equal(receipt.packageClosureVerified, true);
  assert.equal(hash(fs.readFileSync(path.join(root, 'public-key.json'))), receipt.publicKeySha256, 'Public fixture key changed');
  assert.deepEqual(receipt.cells.map(c => c.id), ids);
  for (const item of [...receipt.packages, ...receipt.artifacts]) {
    const file = path.resolve(root, item.file);
    assert(file.startsWith(root + path.sep));
    assert.equal(hash(fs.readFileSync(file)), item.sha256, 'Retained artifact changed: ' + item.file);
  }
  for (const cell of receipt.cells) {
    assert.equal(hash(fs.readFileSync(path.join(root, cell.file))), cell.sha256);
    assert.equal(cell.memoryBytes, 2097152);
  }
  return { root, receipt, sha256: hash(bytes) };
}
function saveFresh(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
}
module.exports = { ids, hash, load, saveFresh };
