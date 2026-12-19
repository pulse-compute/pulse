'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const cli = require('../../../../../packages/provider-fastly/src/testing/fastly-cli');

module.exports = async function local(wasm) {
  const launcher = cli.inspectFastlyComputeLauncher({ viceroyBinary: process.env.PULSE_VICEROY_BIN, required: true });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-operators-'));
  const key = 'px:private-tenant:item:audience:html:r1:v1:utf8';
  const access = 'private-credential';
  let server, options, calls;
  const origin = http.createServer((req, res) => {
    res.setHeader('cache-control', 'private, no-store');
    if (req.url === '/') return res.end();
    calls.push(req.url);
    if (req.url === '/value') {
      if (req.headers['x-access']) return res.writeHead(400).end();
      return res.writeHead(options.badStatus ? 500 : 200).end('edition·' + options.key + '·✓');
    }
    if (req.headers['x-access'] !== access || (options.revoke && req.url === '/verify'))
      return res.writeHead(403).end();
    res.writeHead(200, { 'x-winner': options.key, 'x-cache-mode': options.mode }).end();
  });
  async function request(input, status, expected) {
    options = { key, mode: 'enabled', ...input };
    calls = [];
    const result = await cli.requestFastlyCompute(server, {
      path: '/page', headers: { 'x-access': options.deny ? 'denied' : access, 'x-cache-mode': 'enabled' },
      timeoutMs: 4000
    });
    assert.equal(result.status, status);
    assert.deepEqual(calls, expected);
    if (status === 200) assert(result.body.equals(Buffer.from('edition·' + options.key + '·✓')));
    else assert(!result.body.includes(options.key));
  }
  try {
    origin.listen(0, '127.0.0.1');
    await once(origin, 'listening');
    const url = 'http://127.0.0.1:' + origin.address().port;
    const manifestFile = path.join(root, 'fastly.toml'), wasmFile = path.join(root, 'app.wasm');
    fs.writeFileSync(manifestFile, cli.renderFastlyLocalConfig({ name: 'operators', backends: { origin: { url, useSni: false } } }));
    fs.writeFileSync(wasmFile, wasm);
    server = await cli.startFastlyComputeServe({ launcher, packageRoot: root, manifestFile, wasmFile });
    const read = ['/current', '/value', '/verify'], warm = ['/current', '/verify'];
    await request({}, 200, read);
    await request({}, 200, warm);
    await request({ deny: true }, 403, ['/current']);
    await request({ revoke: true }, 403, warm);
    await request({ mode: 'off' }, 200, read);
    const next = key.replace(':r1:', ':r2:');
    await request({ key: next, badStatus: true }, 502, read);
    await request({ key: next, revoke: true }, 403, read);
    await request({ key: next }, 200, read);
    await request({ key: next }, 200, warm);
    await request({}, 200, warm);
    await server.stop();
    const output = server.logs.stdout;
    server = undefined;
    for (const secret of [key, next, access, url]) assert(!output.includes(secret));
    const counts = require('./counters.cjs').counters();
    const prefix = 'cache-ops :: ';
    for (const line of output.split(/(?<=\n)/)) {
      if (line.startsWith(prefix)) assert(counts.observe(line.slice(prefix.length)));
    }
    const { wait, ...totals } = counts.snapshot();
    assert(wait <= 9);
    assert.deepEqual(totals, { hit: 3, miss: 4, fill: 2, bypass: 1, error: 1, cleanup: 2, 'cleanup-error': 0 });
    console.log('ok - Viceroy authorization, bypass, rejected fills, publication and rollback');
  } finally {
    if (server) await server.stop();
    origin.closeAllConnections();
    origin.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
};
