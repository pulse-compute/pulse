'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { launch } = require('../hosted/local.cjs');
const { waitCounters } = require('./counters.cjs');

module.exports = async function replay(root, native, prepared) {
  const key = 'px:canary-tenant:item:audience:html:r1:v1:utf8';
  const bytes = 'edition·' + key + '·✓';
  const leader = Promise.withResolvers(), fallback = Promise.withResolvers();
  let owner, alternate, runner;
  const calls = { current: 0, verify: 0, value: 0, fallback: 0, rejected: 0 };
  const origin = http.createServer((req, res) => {
    res.setHeader('cache-control', 'private, no-store');
    const access = req.headers['x-access'];
    if (req.url === '/value' || req.url === '/fallback') {
      if (access) return res.writeHead(400).end();
      if (req.url === '/value') {
        if (++calls.value > 1) return res.end(bytes);
        owner = res;
        return leader.resolve();
      }
      // Single origin-side slot. Reject excess work before reading content.
      if (alternate) {
        calls.rejected++;
        return res.writeHead(503).end();
      }
      calls.fallback++;
      alternate = res;
      res.once('close', () => { alternate = undefined; });
      return fallback.resolve();
    }
    if (req.url !== '/current' && req.url !== '/verify') return res.writeHead(404).end();
    calls[req.url.slice(1)]++;
    const role = /^canary-(required|optional|fallback|off)$/.exec(access)?.[1];
    if (!role) return res.writeHead(403).end();
    res.writeHead(200, { 'x-winner': key, 'x-cache-mode': role === 'off' ? 'off' : 'enabled',
      'x-wait-policy': role }).end();
  });
  async function request(role, status, body = bytes) {
    const response = await fetch(runner.service.baseUrl + '/page', {
      headers: { 'x-access': 'canary-' + role, 'x-wait-policy': 'fallback', 'x-cache-mode': 'enabled' },
      signal: AbortSignal.timeout(5000)
    });
    assert.equal(response.status, status, role);
    assert((await response.text()) === body, role);
  }
  async function start(file, artifact) {
    const target = path.join(root, file);
    fs.writeFileSync(target, artifact.wasm);
    runner = await launch(target, 'http://127.0.0.1:' + origin.address().port);
  }
  try {
    origin.listen(0, '127.0.0.1');
    await once(origin, 'listening');
    await start('bounded.wasm', native);
    const fill = request('required', 200);
    await Promise.race([leader.promise, fill]);
    assert(owner);
    const admitted = request('fallback', 200);
    await Promise.race([fallback.promise, admitted, fill]);
    assert(alternate);
    await Promise.all([request('fallback', 503, 'unavailable'), request('required', 503, 'unavailable'),
      request('optional', 200, 'omitted')]);
    assert(!owner.writableEnded && !alternate.writableEnded);
    alternate.end(bytes);
    await admitted;
    owner.end(bytes);
    await fill;
    await request('required', 200);
    assert.equal(calls.value, 1);
    await request('off', 200);
    await request('deny', 403, 'denied');
    assert.deepEqual(calls, { current: 8, verify: 4, value: 2, fallback: 1, rejected: 1 });
    await runner.close();
    const output = runner.service.logs.stdout;
    runner = undefined;
    for (const secret of ['canary-', key, bytes, 'https://origin.test', 'pulse:ct1:']) assert(!output.includes(secret));
    const counts = waitCounters(), prefix = 'cache-ops :: ';
    for (const line of output.split(/(?<=\n)/)) {
      if (line.startsWith(prefix)) assert(counts.observe(line.slice(prefix.length)));
    }
    assert.deepEqual(counts.snapshot(), { ready: 2, timeout: 4, skipped: 0, failed: 0, 'cleanup-failed': 0,
      omitted: 1, unavailable: 2, fallback: 1, bypass: 1 });

    await start('prepared.wasm', prepared);
    await request('required', 200);
    await request('deny', 403, 'denied');
    assert.deepEqual(calls, { current: 10, verify: 5, value: 3, fallback: 1, rejected: 1 });
    console.log('ok - BOUND-04A Viceroy four followers, one fallback slot, warm hit, bypass and prepared rollback');
  } finally {
    origin.closeAllConnections();
    origin.close();
    if (runner) await runner.close();
  }
};
