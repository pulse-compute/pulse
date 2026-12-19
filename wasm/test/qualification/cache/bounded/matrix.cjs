'use strict';
const assert = require('node:assert/strict');
const { content } = require('./cases.cjs');

function schedules(budget) {
  const list = [];
  function add(scenario, trials, delay = 0, prior = 0, followers = 0) {
    for (let i = 1; i <= trials; i++) list.push({ scenario, i, delay, prior, followers, id: list.length + 1 });
  }
  for (const delay of [40,700]) add('burst-' + delay, 10, delay, 0, 11);
  for (const remaining of [350,200]) add('remaining-' + remaining, 5, 700, budget - remaining, 2);
  if (budget === 1000) add('original', 1, 750, 550, 1);
  else add('late', 2, 1500, 1100, 2);
  add('cancel', 5);
  add('bypass', 1);
  add('denied', 1);
  return list;
}

function requests(t) {
  const owner = { role: 'owner', policy: 'required' };
  if (['bypass','denied'].includes(t.scenario)) return [owner];
  const followers = Array.from({ length: t.followers }, (_, i) => ({
    role: 'follower', policy: i < Math.floor(t.followers / 2) ? 'optional' : 'required'
  }));
  const retry = t.scenario === 'cancel' ? [{ role: 'retry', policy: 'required' }] : [];
  const warm = Array.from({ length: t.followers === 11 ? 12 : 1 }, () => ({ role: 'warm', policy: 'required' }));
  return [owner, ...followers, ...retry, ...warm];
}

function outcome(t, req, kind, budget) {
  if (req.role === 'warm') return 'hit';
  if (req.role === 'retry') return 'filled';
  if (req.role === 'owner') {
    if (t.scenario === 'cancel' || t.scenario === 'denied') return 'denied';
    return t.scenario === 'bypass' ? 'bypass' : 'filled';
  }
  if (kind === 'sync') return t.prior + t.delay >= budget ? 'expired' : 'hit';
  if (t.delay === 40) return 'hit';
  return (budget - t.prior <= 250 ? 'skipped' : 'timeout') + (req.policy === 'optional' ? '-omitted' : '-unavailable');
}

function measure(response, key, expected, ms, budget) {
  const [tag, decision] = expected.split('-');
  const marker = response.headers.find(([name]) => name.toLowerCase() === 'x-result')?.[1];
  const status = { denied: 403, expired: 504, unavailable: 503 }[decision || tag] || 200;
  const text = decision || ({ denied: 'denied', expired: 'Gateway Timeout' })[tag] || content(key);
  assert.equal(response.status, status, expected + ' status ' + response.status);
  assert.equal(marker, ['denied','expired'].includes(tag) ? undefined : tag);
  const bytes = response.bodyBytes || response.body;
  assert(bytes.equals(Buffer.from(text)), 'Incorrect bytes for ' + expected);
  return { completion: expected, status, bytes: bytes.length, ms: +ms.toFixed(3),
    overrunMs: +Math.max(0, ms - budget).toFixed(3) };
}

function reconcile(t, samples) {
  const reads = samples.reduce((s,r) => s + r.reads, 0);
  assert.equal(reads, t.scenario === 'denied' ? 0 : t.scenario === 'cancel' ? 2 : 1);
  for (const r of samples) {
    assert.equal(r.current, 1);
    assert.equal(r.verify, Number(['hit','filled','bypass'].includes(r.completion) ||
      (t.scenario === 'cancel' && r.role === 'owner')));
    assert.equal(r.reads, Number(['owner','retry'].includes(r.role) && t.scenario !== 'denied'));
  }
}

function stats(samples) {
  const distribution = field => {
    const sorted = samples.map(r => r[field]).sort((a,b) => a-b);
    const at = q => sorted[Math.ceil(q * sorted.length) - 1];
    return { p50: at(.5), p95: at(.95), max: sorted.at(-1) };
  };
  const sum = key => samples.reduce((s,r) => s + r[key], 0);
  const completions = {};
  for (const r of samples) completions[r.completion] = (completions[r.completion] || 0) + 1;
  return { n: samples.length, ms: distribution('ms'), overrunMs: distribution('overrunMs'),
    overruns: samples.filter(s => s.overrunMs > 0).length, completions, hits: completions.hit || 0,
    omitted: samples.filter(s => s.completion.endsWith('-omitted')).length, bypasses: completions.bypass || 0,
    current: sum('current'), verify: sum('verify'), reads: sum('reads'), responseBytes: sum('bytes') };
}
function summarize(trials) {
  const groups = {};
  for (const t of trials) for (const s of t.samples) {
    const group = [t.budget,t.kind,t.scenario,s.role].join('/');
    (groups[group] ||= []).push(s);
  }
  return Object.fromEntries(Object.entries(groups).map(([k,v]) => [k, stats(v)]));
}
module.exports = { schedules, requests, outcome, measure, reconcile, summarize };
