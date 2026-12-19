'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const { createNodeLauncher } = require('@pulse-compute/provider-node/server');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function request(port, route = '/hello', { method = 'GET', body, held = false, headers = {} } = {}) {
  let req;
  const result = new Promise((resolve, reject) => {
    req = http.request({ host: '127.0.0.1', port, path: route, method, agent: false, headers }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', value => { body += value; }); res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject); req.setTimeout(8000, () => req.destroy(Error('partition fixture deadline')));
    if (held) { req.setHeader('content-length', '5'); req.flushHeaders(); req.write('x'); } else req.end(body);
  });
  result.catch(() => {});
  return { result, cancel() { req.destroy(); } };
}
const part = (host, name) => host.status().observation.partitions.find(row => row.name === name);
async function waitFor(predicate) {
  for (let i = 0; i < 800; i++) { if (predicate()) return; await delay(5); }
  assert.fail('partition ownership state timeout');
}
const idle = host => waitFor(() => host.status().observation.ownedRequests === 0);
function options(target) {
  return { target, buildDir: path.resolve('dist-' + target), port: 0, config: { name: 'partition-proof', origin: 'http://private.invalid/path' },
    maxDurationMs: 5000, shutdownTimeoutMs: 50, maxConcurrentRequests: 3, maxRequestBodyBytes: 16,
    admission: { partitions: { foreground: 2, worker: 1 }, defaultPartition: 'foreground', routes: [
      { partition: 'worker', pathPrefix: '/echo', method: 'POST' }, { partition: 'worker', pathPrefix: '/fetch' }
    ] } };
}
(async () => {
  for (const target of ['native', 'javascript']) {
    const events = [], input = options(target), host = createNodeLauncher({ ...input, onObservation: e => events.push(e) });
    input.admission.partitions.worker = 100; input.admission.routes[0].partition = 'foreground';
    const held = [];
    try {
      const port = (await host.start()).address.port;
      const worker = request(port, '/echo', { method: 'POST', held: true }); held.push(worker);
      await waitFor(() => part(host, 'worker').ownedRequests === 1);
      const before = host.status().observation;
      for (let wave = 0; wave < 4; wave++) {
        const rows = await Promise.all(Array.from({ length: 16 }, (_, n) => request(port, n % 2 ? '/echo?partition=foreground' : '/junk/../echo',
          { method: 'POST', body: 'x', headers: { 'x-pulse-partition': 'foreground' } }).result));
        assert.ok(rows.every(row => row.status === 503 && row.body === 'Service Unavailable'));
      }
      assert.equal(host.status().observation.requestsStarted, before.requestsStarted);
      assert.equal(host.status().observation.effects.started, before.effects.started);
      assert.equal(part(host, 'worker').admissionRejected, 64);
      assert.equal(part(host, 'foreground').availableRequests, 2);
      for (let i = 0; i < 16; i++) assert.deepEqual(await request(port).result, { status: 200, body: 'partition-proof' });
      // Prefix segments and method filters do not accidentally consume worker capacity.
      assert.notEqual((await request(port, '/echoes').result).status, 503);
      assert.notEqual((await request(port, '/echo').result).status, 503);
      const foreground = Array.from({ length: 2 }, () => request(port, '/hello', { method: 'POST', held: true })); held.push(...foreground);
      await waitFor(() => host.status().observation.ownedRequests === 3);
      assert.equal((await request(port).result).status, 503);
      assert.equal((await request(port, '/_pulse/ready').result).status, 200);
      assert.equal(host.status().observation.peakOwnedRequests, 3);
      worker.cancel(); await worker.result.catch(() => {});
      await waitFor(() => part(host, 'worker').ownedRequests === 0);
      for (let i = 0; i < 16; i++) assert.deepEqual(await request(port, '/echo', { method: 'POST', body: 'hello' }).result, { status: 200, body: 'hello' });
      assert.equal((await request(port).result).status, 503);
      for (const r of foreground) r.cancel(); await Promise.allSettled(foreground.map(r => r.result)); await idle(host);
      assert.equal((await request(port, '/echo', { method: 'POST', body: Buffer.from([255]) }).result).status, 400); await idle(host);
      assert.equal(part(host, 'worker').availableRequests, 1); assert.equal(part(host, 'foreground').availableRequests, 2);
      assert.equal(part(host, 'worker').peakOwnedRequests, 1); assert.equal(part(host, 'foreground').peakOwnedRequests, 2);
      assert.ok(events.some(e => e.type === 'admission-rejected' && e.partition === 'worker'));
      assert.ok(events.some(e => e.type === 'request-completed' && e.partition === 'foreground'));
      assert.equal((await host.close()).forced, false);
    } finally { for (const r of held) r.cancel(); await host.close(); }

    // Expired worker transport and delayed body disposal remain in their original
    // partition across restart while foreground requests continue to complete.
    const originalFetch = globalThis.fetch, transport = deferred(), cleanup = deferred();
    globalThis.fetch = () => transport.promise;
    const lateEvents = [], retained = createNodeLauncher({ ...options(target), maxDurationMs: 300, networkFetch: true, onObservation: e => lateEvents.push(e) });
    try {
      let port = (await retained.start()).address.port;
      const expired = request(port, '/fetch').result;
      await waitFor(() => part(retained, 'worker').effects.pending === 1);
      assert.equal((await expired).status, 504);
      const old = part(retained, 'worker');
      assert.equal(old.ownedRequests, 1); assert.ok(old.oldestOwnedRequestAgeMs > 0);
      assert.equal((await retained.close()).forced, true);
      port = (await retained.start()).address.port;
      assert.equal((await request(port, '/fetch').result).status, 503);
      assert.deepEqual(await request(port).result, { status: 200, body: 'partition-proof' });
      transport.resolve(new Response(new ReadableStream({ cancel() { return cleanup.promise; } })));
      await waitFor(() => part(retained, 'worker').effects.pending === 0 && part(retained, 'worker').cleanup.pending === 1);
      assert.equal(part(retained, 'worker').ownedRequests, 1);
      assert.ok(part(retained, 'worker').oldestOwnedRequestAgeMs >= old.oldestOwnedRequestAgeMs);
      assert.equal((await request(port, '/echo', { method: 'POST', body: 'hello' }).result).status, 503);
      assert.deepEqual(await request(port).result, { status: 200, body: 'partition-proof' });
      cleanup.resolve(); await idle(retained);
      assert.equal(part(retained, 'worker').oldestOwnedRequestAgeMs, null);
      assert.equal(part(retained, 'worker').cleanup.oldestPendingAgeMs, null);
      assert.deepEqual(await request(port, '/echo', { method: 'POST', body: 'hello' }).result, { status: 200, body: 'hello' });
      assert.ok(lateEvents.some(e => e.type === 'cleanup-settled' && e.partition === 'worker' && e.generation === 1 && e.late));
      assert.ok(!JSON.stringify(lateEvents).includes('private.invalid'));
      assert.equal((await retained.close()).forced, false);
    } finally { globalThis.fetch = originalFetch; cleanup.resolve(); transport.resolve(new Response('done')); await retained.close(); }
    console.log('ok - ' + target + ' fixed admission pools: bidirectional progress, retry rejection before work, normalized routing, readiness, failed input, deadline, cross-generation effect/body cleanup and recovery');
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
