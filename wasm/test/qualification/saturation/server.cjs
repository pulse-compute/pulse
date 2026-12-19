'use strict';
// Measured child: no compiler, client result rows, event history, or growing keys.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');
const v8 = require('node:v8');
const load = createRequire(path.join(process.cwd(), 'package.json'));
let codecBuilds = 0;
// Explicit experiment only: keep generated immutable codecs on one loaded build.
// No public option, product patch, global cache, or request/guest reuse is added.
if (process.argv.includes('--reuse-codecs')) {
  const build = load(path.join(path.dirname(load.resolve('@pulse-compute/provider-node/server')), 'build.js'));
  const originalLoad = build.loadBuild;
  const { createSchemaCodecs } = load('@pulse-compute/wasm-host-runtime/runtime/canonical-native-host');
  build.loadBuild = options => {
    const loaded = originalLoad(options);
    if (loaded.native) { loaded.schemaCodecs = createSchemaCodecs(loaded.native.plan.schemas.registry); codecBuilds++; }
    return loaded;
  };
}
const { createNodeLauncher } = load('@pulse-compute/provider-node/server');
let launcher, observed = 0, fetches = [], cancellations = [], inject = false;
const originalFetch = globalThis.fetch;
globalThis.fetch = (...args) => inject
  ? new Promise(resolve => fetches.push(resolve)) // Deliberately ignores abort.
  : originalFetch(...args);
const turn = () => new Promise(resolve => setImmediate(resolve));
function resources() {
  const result = {};
  for (const name of process.getActiveResourcesInfo()) result[name] = (result[name] || 0) + 1;
  return result;
}
async function snapshot() {
  const status = launcher.status();
  assert.equal(status.activeRequests, 0);
  assert.equal(status.observation.ownedRequests, 0);
  assert.equal(status.observation.effects.pending, 0);
  assert.equal(status.observation.cleanup.pending, 0);
  // Let HTTP socket close callbacks run before collecting equal-state samples.
  await turn(); await turn();
  const beforeGc = process.memoryUsage();
  global.gc(); await turn(); global.gc(); await turn();
  return { atMs: performance.now(), memory: process.memoryUsage(), beforeGc,
    spaces: v8.getHeapSpaceStatistics(), resources: resources(), observed, codecBuilds,
    cpu: process.cpuUsage(), status: launcher.status() };
}
process.on('message', async message => {
  try {
    let result;
    if (message.op === 'start') {
      launcher = createNodeLauncher({ target: message.target, buildDir: message.buildDir,
        port: 0, strict: false, maxConcurrentRequests: 8, maxConnections: 128,
        maxDurationMs: message.maxDurationMs || 1000, shutdownTimeoutMs: 100,
        maxRequestBodyBytes: 1024, networkFetch: true,
        config: { name: 'fixed', origin: 'http://transport.invalid/' },
        secrets: message.secrets || {},
        kv: { static: { '/index.html': '<html>fixed café</html>' } },
        ...(message.observe ? {onObservation(){observed++;}} : {}) });
      result = await launcher.start();
    } else if (message.op === 'status') result = launcher.status();
    else if (message.op === 'snapshot') result = await snapshot();
    else if (message.op === 'heap') result = v8.writeHeapSnapshot(message.file);
    else if (message.op === 'inject') { inject = true; result = {}; }
    else if (message.op === 'release-fetch') {
      const pending = fetches; fetches = [];
      for (const resolve of pending) resolve(new Response(new ReadableStream({
        cancel(){ return new Promise(done => cancellations.push(done)); }
      })));
      await turn(); result = { released: pending.length, pendingBodies: cancellations.length };
    } else if (message.op === 'release-body') {
      const pending = cancellations; cancellations = []; inject = false;
      for (const resolve of pending) resolve();
      await turn(); result = { released: pending.length };
    } else if (message.op === 'close') result = await launcher.close();
    else if (message.op === 'restart') result = await launcher.start();
    else throw Error('Unknown probe operation');
    process.send({ id: message.id, result });
  } catch (error) { process.send({ id: message.id, error: error.stack }); }
});
process.on('disconnect', () => process.exit());
