'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { launch } = require('../qualification/cache/hosted/local.cjs');

// Gate only the caller that already owns the transaction. The waiter never
// has to read content to resolve contention. No cache handles cross HTTP.
module.exports = async function competition(native) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bounded-competition-'));
  let runner, entered, joined, gate;
  const origin = http.createServer((req, res) => {
    if (req.url === '/join') {
      res.end('ok');
      joined.resolve();
    } else if (req.url === '/gate' && !gate) {
      gate = res;
      entered.resolve();
    } else res.writeHead(500).end();
  });
  try {
    origin.listen(0, '127.0.0.1');
    await once(origin, 'listening');
    const file = path.join(dir, 'main.wasm');
    fs.writeFileSync(file, native.wasm);
    runner = await launch(file, 'http://127.0.0.1:' + origin.address().port);
    async function get(key, route = '/page') {
      const res = await fetch(runner.service.baseUrl + route, {
        headers: { 'x-case': key }, signal: AbortSignal.timeout(5000)
      });
      const text = await res.text();
      assert.equal(res.status, 200, route + ' ' + text);
      return text;
    }
    for (const variant of ['abandon', 'fill', 'cancel']) {
      gate = null;
      entered = Promise.withResolvers();
      joined = Promise.withResolvers();
      const leader = get(variant, variant === 'cancel' ? '/release' : '/hold');
      await Promise.race([entered.promise, leader]);
      assert(gate);
      if (variant === 'abandon') {
        // Require both waiters to finish before allowing the owner to fill.
        const waiters = await Promise.all([get(variant), get(variant)]);
        assert.deepEqual(waiters, ['timeout', 'timeout']);
        assert(!gate.writableEnded);
        gate.end('ok');
        assert.equal(await leader, 'filled');
      } else {
        const follower = get(variant, '/join');
        await Promise.race([joined.promise, follower]);
        // Entry is observable, select itself is private. The injected host
        // separately proves the ordering inside the select call.
        await sleep(30);
        gate.end('ok');
        assert.deepEqual(await Promise.all([leader, follower]), variant === 'cancel'
          ? ['cancelled', 'filled'] : ['filled', 'hit']);
      }
      assert.equal(await get(variant), 'hit');
      console.log('ok - Viceroy bounded competition', variant, 'and warm hit');
    }
    assert.equal(await get('early', '/early'), 'early');
    assert.equal(await get('early'), 'filled');
    assert.equal(await get('early'), 'hit');
  } finally {
    if (gate && !gate.writableEnded) gate.destroy();
    if (runner) await runner.close();
    origin.closeAllConnections();
    origin.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
