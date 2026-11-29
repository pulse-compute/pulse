'use strict';
const assert = require('node:assert/strict');
const https = require('node:https');
const http = require('node:http');
async function nodeInputCases({ execute, profile, cap, record }) {
  let mode,
    code,
    requests = 0;
  const sockets = new Set();
  const origin = http.createServer((req, res) => {
    requests++;
    req.on('error', () => {});
    if (mode === 'early') {
      res.writeHead(code, { 'content-length': '0' }).end();
      return;
    }
    req.resume();
    req.once('end', () => res.writeHead(200, { 'content-length': '0' }).end());
  });
  origin.on('connection', (s) => {
    sockets.add(s);
    s.once('close', () => sockets.delete(s));
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const direct = https.request;
  let dispatches;
  https.request = (url, opts) => {
    dispatches++;
    assert.equal(url, 'https://objects.example.invalid/o1-fixture/input');
    if (mode === 'send-error') throw Error('fixture transport fault');
    return http.request('http://127.0.0.1:' + origin.address().port + '/o1-fixture/input', opts);
  };
  async function run(name, status, reason, earlyStatus) {
    mode = name;
    code = earlyStatus;
    dispatches = 0;
    const controller = new AbortController();
    let reads = 0,
      cancels = 0;
    const size = name === 'short' ? 0 : name === 'long' ? 2 : 1;
    const body = new ReadableStream(
      {
        pull(c) {
          reads++;
          if (name === 'disconnect-during') {
            controller.abort(Error('fixture disconnect'));
            return;
          }
          if (name === 'early') return new Promise(() => {});
          if (size) c.enqueue(Buffer.alloc(size, 255));
          c.close();
        },
        cancel() {
          cancels++;
        }
      },
      { highWaterMark: 0 }
    );
    const before = requests;
    if (name === 'disconnect-before') controller.abort(Error('fixture disconnect'));
    const future = execute(body, name === 'limit' ? cap + 1 : 1, controller.signal);
    if (name.startsWith('disconnect')) await assert.rejects(future);
    else {
      const result = await future;
      assert.equal(result.status, status, JSON.stringify({ profile, name, result }));
      if (reason) assert.equal(result.reason, reason);
    }
    assert.equal(dispatches, ['limit', 'disconnect-before'].includes(name) ? 0 : 1, name);
    if (['limit', 'disconnect-before', 'send-error'].includes(name)) assert.equal(reads, 0, name);
    assert(cancels <= 1 && requests - before <= 1);
    for (let i = 0; i < 40 && sockets.size; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(sockets.size, 0, name + ' leaked origin connection');
    record({
      profile: profile + '-input',
      mode: name,
      earlyStatus,
      status,
      reads,
      cancels,
      dispatches,
      openSockets: sockets.size
    });
  }
  try {
    for (const row of [
      ['limit', 'not-stored', 'too-large'],
      ['short', 'unknown', 'protocol'],
      ['long', 'unknown', 'protocol'],
      ['send-error', 'unknown', 'transport'],
      ['disconnect-before', 'cancelled'],
      ['disconnect-during', 'cancelled'],
      ...[
        [200, 'unknown', 'protocol'],
        [403, 'not-stored', 'not-authorized'],
        [408, 'unknown', 'timeout'],
        [429, 'not-stored', 'throttled'],
        [503, 'unknown', 'unavailable'],
        [307, 'unknown', 'protocol']
      ].map(([status, outcome, reason]) => ['early', outcome, reason, status])
    ]) {
      await run(...row);
      await run('recovery', 'stored');
    }
  } finally {
    https.request = direct;
    origin.closeAllConnections();
    await new Promise((r) => origin.close(r));
  }
}
module.exports = { nodeInputCases };
