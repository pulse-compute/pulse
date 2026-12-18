'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const cli = require('@pulse-compute/provider-fastly/testing/fastly-cli');
const { variants, budgets, access, keyFor, content } = require('./cases.cjs');
const { schedules, requests, measure, outcome, reconcile, summarize } = require('./matrix.cjs');

// Exactly one active trial per backend. Policy receipts are per request.
// The owner reaches /value before followers can enter lookup.
async function start(launcher, out, kind, budget, privateValues) {
  const root = fs.mkdtempSync(path.resolve('viceroy-'));
  let server, active;
  const origin = http.createServer((req,res) => {
    res.setHeader('cache-control', 'private, no-store');
    if (req.url === '/') return res.end();
    const token = req.headers['x-access'];
    const bad = () => { active.unexpected++; res.writeHead(400).end(); };
    if (req.url === '/value') {
      if (token || !active.reader) return bad();
      active.reader.reads++;
      active.ownerAt = performance.now();
      active.owner.resolve();
      for (const send of active.held) send();
      return setTimeout(() => res.end(content(active.key)), active.t.delay);
    }
    const row = active.tokens.get(token);
    if (!row || !['/current','/verify'].includes(req.url)) return bad();
    const stage = req.url.slice(1);
    row[stage]++;
    if (active.t.scenario === 'denied' || (active.t.scenario === 'cancel' && stage === 'verify' && row.role === 'owner'))
      return res.writeHead(403).end();
    const send = () => {
      if (stage === 'current') row.policyMs = +(performance.now() - row.begin).toFixed(3);
      res.writeHead(200, { 'x-winner': active.key, 'x-wait-policy': row.policy,
        'x-cache-mode': active.t.scenario === 'bypass' ? 'off' : 'enabled' }).end();
    };
    if (active.t.prior && row.role === 'follower' && stage === 'current') {
      active.held.push(send);
      if (active.held.length === active.t.followers) active.joined.resolve();
    } else send();
  });
  async function close() {
    try { if (server) await server.stop(); }
    finally {
      origin.closeAllConnections();
      await new Promise(resolve => origin.close(resolve));
      fs.rmSync(root, { recursive: true, force: true });
    }
    if (server) assert(server.child.exitCode !== null || server.child.signalCode !== null);
    assert(!origin.listening && !fs.existsSync(root));
  }
  try {
    origin.listen(0,'127.0.0.1');
    await once(origin,'listening');
    const url = 'http://127.0.0.1:' + origin.address().port;
    privateValues.add(url);
    const manifestFile = path.join(root, 'fastly.toml');
    fs.writeFileSync(manifestFile, cli.renderFastlyLocalConfig({ name: 'bounded-proof', backends: { origin: { url, useSni: false } } }));
    server = await cli.startFastlyComputeServe({ launcher, packageRoot: root, manifestFile,
      wasmFile: path.join(out, kind + '-' + budget + '.wasm') });
  } catch (e) { await close(); throw e; }

  async function trial(t) {
    const key = keyFor(t.id);
    active = { key, t, tokens: new Map(), held: [], joined: Promise.withResolvers(), owner: Promise.withResolvers(), unexpected: 0 };
    const samples = requests(t).map(req => ({ ...req, current: 0, verify: 0, reads: 0 }));
    const call = async row => {
      const token = access + active.tokens.size;
      active.tokens.set(token, row);
      if (row.role === 'owner' || row.role === 'retry') active.reader = row;
      row.begin = performance.now();
      const response = await cli.requestFastlyCompute(server, { path: '/page', headers: { 'x-access': token }, timeoutMs: 5000 });
      row.end = performance.now();
      Object.assign(row, measure(response, key, outcome(t,row,kind,budget), row.end - row.begin, budget));
    };
    const followers = samples.filter(r => r.role === 'follower');
    const owner = samples[0];
    const lead = async () => {
      if (t.prior) { await active.joined.promise; await sleep(t.prior); }
      await call(owner);
      if (t.followers) assert.equal(active.reader.reads, 1);
    };
    const follow = async () => {
      if (!followers.length) return;
      if (!t.prior) await active.owner.promise;
      await Promise.all(followers.map(call));
    };
    await Promise.all([lead(), follow()]);
    active.reader = null;
    for (const retry of samples.filter(r => r.role === 'retry')) await call(retry);
    active.reader = null;
    await Promise.all(samples.filter(r => r.role === 'warm').map(call));
    assert.equal(active.unexpected, 0);
    reconcile(t, samples);
    for (const row of followers) {
      row.finishedBeforeOwner = row.end < owner.end;
      row.launchOffsetMs = +(row.begin - active.ownerAt).toFixed(3);
      if (kind === 'bounded' && t.delay > 150) {
        assert(row.finishedBeforeOwner);
        assert(row.ms < budget);
      }
    }
    for (const row of samples) { delete row.begin; delete row.end; }
    return { kind, budget, ...t, samples };
  }
  return { trial, close };
}

module.exports = async function local(out, privateValues, launcher) {
  const trials = [];
  for (const budget of budgets) {
    const runners = {};
    try {
      for (const kind of variants) runners[kind] = await start(launcher, out, kind, budget, privateValues);
      for (const t of schedules(budget)) {
        for (const kind of t.id % 2 ? variants : variants.toReversed()) {
          try { trials.push(await runners[kind].trial(t)); }
          catch (e) { throw new Error([kind,budget,t.scenario,t.i,e.message].join(' '), { cause: e }); }
        }
      }
    } finally { await Promise.all(Object.values(runners).map(r => r.close())); }
  }
  return { trials, summary: summarize(trials), cleanup: { originsClosed: true, serversStopped: true, removed: true } };
};
