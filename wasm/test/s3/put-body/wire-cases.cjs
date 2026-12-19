'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const { setTimeout: delay } = require('node:timers/promises');
const { verify } = require('../upload-01/local.cjs');

async function wireCases({ profile, cap, secrets, record, start }) {
  const attempts = new Map();
  const objects = new Map();
  const open = new Map();
  let behavior, failure, server;
  const origin = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.end('healthy');
      return;
    }
    open.set(res, req.url);
    res.on('close', () => open.delete(res));
    (async () => {
      assert.equal(req.method, 'PUT');
      assert.equal(req.headers.host, 'objects.example.invalid');
      assert.equal(req.headers['x-amz-content-sha256'], 'UNSIGNED-PAYLOAD');
      assert(
        verify(req.method, req.url, req.headers, {
          region: 'us-east-1',
          accessId: secrets.S3_ACCESS_KEY_ID,
          secret: secrets.S3_SECRET_ACCESS_KEY
        })
      );
      attempts.set(req.url, (attempts.get(req.url) || 0) + 1);
      const mode = behavior;
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
        if (mode === 'paced') await delay(8);
      }
      const bytes = Buffer.concat(chunks);
      assert.equal(bytes.length, Number(req.headers['content-length']));
      if (mode === 'stall' || mode === 'cancel-ack' || mode === 'ok' || mode === 'paced')
        objects.set(req.url, bytes);
      if (mode === 'stall' || mode === 'cancel-ack') return;
      if (mode === 'reset') {
        res.destroy();
        return;
      }
      const body = mode === 'bad-ack' ? 'x' : '';
      res
        .writeHead(typeof mode === 'number' ? mode : 200, { 'content-length': Buffer.byteLength(body) })
        .end(body);
    })().catch((err) => {
      if (err.code !== 'ECONNRESET') failure = err;
      res.destroy();
    });
  });
  await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve));
  const originUrl = 'http://127.0.0.1:' + origin.address().port;
  const direct = https.request;
  // Preserve the signed request. Only route its TLS destination to the test origin.
  if (profile.startsWith('node'))
    https.request = (url, opts) => {
      const parsed = new URL(url);
      assert.equal(parsed.origin, 'https://objects.example.invalid');
      return http.request(originUrl + parsed.pathname, opts);
    };
  let sequence = 0;
  async function run(mode, size, status, reason) {
    behavior = mode;
    const key = 'public %/' + ++sequence;
    const uri = '/o1-fixture/' + key.split('/').map(encodeURIComponent).join('/');
    const bytes = Buffer.alloc(size);
    for (let i = 0; i < size; i++) bytes[i] = (i * 31 + (i >> 8)) & 255;
    const headers = { 'content-length': String(size), 'x-object-key': key };
    if (mode === 'cancel-ack') {
      const req = http.request(server.baseUrl, { method: 'POST', headers });
      req.on('error', () => {});
      try {
        req.end(bytes);
        for (let i = 0; i < 100 && !objects.has(uri); i++) await delay(8);
        assert.deepEqual(objects.get(uri), bytes, 'origin received the body before disconnect');
      } finally {
        req.destroy();
      }
    } else {
      const response = await fetch(server.baseUrl, {
        method: 'POST',
        body: bytes,
        headers,
        signal: AbortSignal.timeout(9000)
      });
      assert.equal(response.status, 200, profile + ' ' + mode);
      const result = await response.json();
      assert.equal(result.status, status, JSON.stringify({ profile, mode, result }));
      if (reason) assert.equal(result.reason, reason);
      if (status === 'stored') assert.equal(result.byteLength, size);
      if (status === 'stored' || mode === 'stall') assert.deepEqual(objects.get(uri), bytes);
    }
    assert.equal(attempts.get(uri) || 0, size > cap ? 0 : 1, 'origin dispatch count');
    if (failure) throw failure;
    // Some engines defer origin release until host teardown. Record before fixture cleanup.
    const openForKey = () => [...open.values()].filter((path) => path === uri).length;
    const graceMs = 2000;
    const deadline = performance.now() + graceMs;
    while (openForKey() && performance.now() < deadline) await delay(10);
    const outstanding = openForKey();
    if (profile.startsWith('node')) assert.equal(outstanding, 0, 'Node origin response remained open');
    record({
      profile,
      mode,
      size,
      outcome: status,
      reason,
      originRequests: attempts.get(uri) || 0,
      exactReadback: objects.has(uri),
      graceMs,
      openOriginResponsesAfterGrace: outstanding
    });
    objects.delete(uri);
  }
  try {
    server = await start(originUrl);
    for (const size of [0, 1, 16383, 16384, 16385, cap]) await run('ok', size, 'stored');
    await run('paced', cap, 'stored');
    for (const [mode, size, status, reason] of [
      ['limit', cap + 1, 'not-stored', 'too-large'],
      [403, 35, 'not-stored', 'not-authorized'],
      [408, 35, 'unknown', 'timeout'],
      [429, 35, 'not-stored', 'throttled'],
      [503, 35, 'unknown', 'unavailable'],
      [307, 35, 'unknown', 'protocol'],
      ['bad-ack', 35, 'unknown', 'protocol'],
      ['stall', 16385, 'unknown', 'timeout'],
      ['cancel-ack', 16385, 'client-disconnected']
    ]) {
      await run(mode, size, status, reason);
      await run('ok', 7, 'stored');
      // Only after independent recovery, release any origin still retained by the emulator.
      for (const response of open.keys()) response.destroy();
    }
  } finally {
    https.request = direct;
    for (const response of open.keys()) response.destroy();
    try {
      await server?.stop();
    } finally {
      origin.closeAllConnections();
      await new Promise((resolve) => origin.close(resolve));
    }
  }
}
module.exports = { wireCases };
