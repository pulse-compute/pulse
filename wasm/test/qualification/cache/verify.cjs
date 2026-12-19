'use strict';
// Use a separately retained receipt digest before trusting any bundle paths.
const assert = require('node:assert/strict');
const path = require('node:path');
const {hash,read,load} = require('../terminal/bundle.cjs');

function verify(directory, expected) {
  const root = require('node:fs').realpathSync(directory);
  const bytes = read(root,'receipt.json');
  assert.equal(hash(bytes),expected,'Receipt changed');
  const receipt = JSON.parse(bytes);
  assert.equal(receipt.version,'pulse.cache-installed.v1');
  assert.equal(receipt.status,'passed');
  assert(receipt.consumerRemoved && receipt.redaction==='passed');
  const terminal = load(path.join(root,'terminal'));
  assert.equal(receipt.terminalSha256,terminal.sha256);
  assert.deepEqual(receipt.candidate,terminal.data.candidate);
  assert.deepEqual(receipt.packages,terminal.data.packages);
  assert.equal(receipt.fixtures.length,2);
  for (const p of receipt.fixtures) assert.equal(hash(read(root,p.file)),p.sha256);
  assert.deepEqual(receipt.artifacts.map(a=>a.id),
    ['fanout','websocket','absent','unused','transaction','simple','live','prepared','unused-cache','bare']);
  for (const a of receipt.artifacts) {
    const wasm = read(root,a.file);
    assert(WebAssembly.validate(wasm));
    assert.equal(wasm.length,a.bytes);
    assert.equal(hash(wasm),a.sha256);
    assert.equal(hash(read(root,a.report)),a.reportSha256);
  }
  assert.deepEqual(receipt.matrix.map(r=>r.id),['live','prepared','simple','transaction']);
  for (const run of receipt.matrix) {
    assert(run.cleanup.originClosed && run.cleanup.serverStopped && run.cleanup.removed);
    if (['simple','transaction'].includes(run.id)) {
      assert.equal(run.cold.contentByBurst.length,10);
      assert.equal(run.cold.n,120);
      assert.equal(run.cold.current,120);
      assert.equal(run.cold.verify,120);
      assert.equal(run.warm.n,120);
    }
  }
  return receipt;
}
if (require.main===module) {
  const receipt = verify(process.argv[2],process.argv[3]);
  console.log(JSON.stringify({status:'verified',source:receipt.candidate.sourceRevision,
    wasm:receipt.artifacts.map(a=>[a.id,a.sha256])}));
}
module.exports = verify;
