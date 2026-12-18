'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { hash, read, load } = require('../../terminal/bundle.cjs');
const { names, variants, budgets, pins, wait } = require('./cases.cjs');
const { schedules, requests, outcome, reconcile, summarize } = require('./matrix.cjs');

function coverage(lane, injected) {
  const rows = new Map(lane.trials.map(t => [[t.budget,t.kind,t.id].join('/'), t]));
  assert.equal(rows.size, lane.trials.length);
  for (const budget of budgets) for (const kind of variants) for (const t of schedules(budget)) {
    const key = [budget,kind,t.id].join('/');
    assert(rows.has(key), 'Missing trial ' + key);
    const { samples, ...actual } = rows.get(key);
    rows.delete(key);
    assert.deepEqual(actual, { budget, kind, ...t });
    assert.deepEqual(samples.map(({ role,policy }) => ({ role,policy })), requests(t));
    reconcile(t, samples);
    for (const r of samples) {
      assert.equal(r.completion, outcome(t,r,kind,budget));
      assert(r.bytes > 0 && Number.isFinite(r.ms) && r.ms >= 0);
      if (injected) {
        assert.equal(r.sends, 1);
        assert.equal(r.cleanupFailed, false);
        if (kind === 'bounded' && r.role === 'follower') {
          const ticks = Math.min(wait.capMs, Math.max(0, budget - t.prior - wait.reserveMs));
          if (!ticks) assert.deepEqual(r.calls, []);
          else {
            assert.equal(r.times.allowance, ticks);
            assert.equal(r.times.wake - r.times.select, Math.min(ticks,t.delay));
          }
        }
      } else if (kind === 'bounded' && r.role === 'follower' && t.delay > wait.capMs) {
        assert.equal(r.finishedBeforeOwner, true);
      }
    }
  }
  assert.equal(rows.size, 0);
  assert.deepEqual(lane.summary, summarize(lane.trials));
}

function verify(directory, expected) {
  const root = fs.realpathSync(directory);
  const bytes = read(root,'receipt.json');
  assert.equal(hash(bytes), expected, 'Receipt changed');
  const r = JSON.parse(bytes);
  assert.equal(r.version,'pulse.bounded-installed.v1');
  assert.equal(r.status,'passed');
  assert.deepEqual(r.wait, wait);
  assert(r.consumerRemoved && r.samePlan.identical && r.wrongGrantRejected);
  const terminal = load(path.join(root,'terminal'));
  assert.equal(r.terminalSha256,terminal.sha256);
  assert.deepEqual(r.candidate,terminal.data.candidate);
  assert.deepEqual(r.packages,terminal.data.packages);
  assert.deepEqual(r.fixtures.map(p => p.name), Object.values(names));
  for (const fixture of r.fixtures) assert.equal(hash(read(root,fixture.file)),fixture.sha256);
  const ids = ['absent','unused','fanout','websocket', ...budgets.flatMap(b =>
    [...variants,'live','prepared'].map(k => k + '-' + b)), 'sensor','bare','unused-bounded'];
  assert.deepEqual(r.artifacts.map(a => a.id), ids);
  for (const a of r.artifacts) {
    const wasm = read(root,a.file);
    assert(WebAssembly.validate(wasm));
    assert.equal(wasm.length,a.bytes);
    assert.equal(hash(wasm),a.sha256);
    assert.equal(hash(read(root,a.report)),a.reportSha256);
    assert.equal(a.grant, pins[a.id.split('-')[0]] || null);
  }
  assert.deepEqual(r.controls.map(c => [c.id,c.budget]), budgets.flatMap(b => [['live',b],['prepared',b]]));
  for (const c of r.controls) {
    assert(c.cleanup.originClosed && c.cleanup.serverStopped && c.cleanup.removed);
    assert.equal(c.cases[0].content, c.id === 'live' ? 4 : 1);
  }
  assert(r.injected.sensor.ready && r.injected.sensor.timeout);
  assert(r.local.cleanup.originsClosed && r.local.cleanup.serversStopped && r.local.cleanup.removed);
  coverage(r.injected, true);
  coverage(r.local, false);
  return r;
}
if (require.main === module) {
  const r = verify(process.argv[2],process.argv[3]);
  console.log(JSON.stringify({ status: 'verified', source: r.candidate.sourceRevision,
    wasm: r.artifacts.map(a => [a.id,a.sha256]), summary: r.local.summary },null,2));
}
module.exports = verify;
