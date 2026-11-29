'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const v8 = require('node:v8');
const instrument = require('./instrument.cjs')(process.argv[2]);
const load = createRequire(path.join(process.cwd(), 'package.json'));
const { createNodeLauncher } = load('@pulse-compute/provider-node/server');
let launcher;
const turn = () => new Promise(resolve => setImmediate(resolve));
async function snapshot() {
  await turn(); await turn();
  const status = launcher.status();
  for (const count of [status.activeRequests, status.observation.ownedRequests, status.observation.effects.pending, status.observation.cleanup.pending]) assert.equal(count, 0);
  global.gc(); await turn(); global.gc(); await turn();
  return { atMs: performance.now(), memory: process.memoryUsage(), cpu: process.cpuUsage(), metrics: instrument.snapshot(), status,
    resources: process.getActiveResourcesInfo().sort() };
}
process.on('message', async message => {
  try {
    let result;
    if (message.op === 'start') {
      launcher = createNodeLauncher({ target: 'native', buildDir: message.buildDir, port: 0, maxConcurrentRequests: 16,
        maxDurationMs: 10000, maxRequestBodyBytes: 1024, secrets: message.secrets });
      result = await launcher.start();
    } else if (message.op === 'reset') { instrument.reset(); result = await snapshot(); }
    else if (message.op === 'snapshot') result = await snapshot();
    else if (message.op === 'heap') result = v8.writeHeapSnapshot(message.file);
    else if (message.op === 'close') result = await launcher.close();
    else throw Error('Unknown profile operation');
    process.send({ id: message.id, result });
  } catch (error) { process.send({ id: message.id, error: error.stack }); }
});
process.on('disconnect', () => process.exit());
