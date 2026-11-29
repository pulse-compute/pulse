'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const v8 = require('node:v8'), inspector = require('node:inspector');
const { createRequire } = require('node:module');
const { createNodeLauncher } = createRequire(path.join(process.cwd(), 'package.json'))('@pulse-compute/provider-node/server');
const allocator = require(process.argv[2]);
let launcher, session;
const turn = () => new Promise(resolve => setImmediate(resolve));
const post = (method, params = {}) => new Promise((resolve, reject) => session.post(method, params, (error, value) => error ? reject(error) : resolve(value)));
function allocatorInfo() {
  // Only global totals, after the last per-arena record. No addresses exported.
  const xml = allocator.info(), totals = xml.slice(xml.lastIndexOf('</heap>') + 7), result = {};
  for (const match of totals.matchAll(/<(total|system|aspace) type="([^"]+)"(?: count="(\d+)")? size="(\d+)"\/>/g)) {
    result[match[1] + '-' + match[2]] = Number(match[4]);
  }
  assert.ok(result['system-current'] > 0);
  return result;
}
function mappings() {
  const result = {}; let bucket;
  for (const line of fs.readFileSync('/proc/self/smaps', 'utf8').split('\n')) {
    const header = line.match(/^[0-9a-f]+-[0-9a-f]+\s+([rwxps-]+)\s+\S+\s+\S+\s+\d+\s*(.*)$/);
    if (header) {
      const [, flags, name] = header;
      bucket = name === '[heap]' ? 'glibc-heap' : name.startsWith('[stack') ? 'stack' : name.startsWith('/') ? (flags.includes('x') ? 'file-executable' : 'file-other') : flags.includes('x') ? 'anonymous-executable' : flags.includes('w') ? 'anonymous-writable' : 'anonymous-other';
      result[bucket] ||= { Size: 0, Rss: 0, Pss: 0, Private_Dirty: 0, Anonymous: 0 };
    } else {
      const metric = line.match(/^(Size|Rss|Pss|Private_Dirty|Anonymous):\s+(\d+) kB$/);
      if (metric && bucket) result[bucket][metric[1]] += Number(metric[2]) * 1024;
    }
  }
  return result;
}
async function snapshot() {
  await turn(); await turn(); global.gc(); await turn(); global.gc(); await turn();
  const status = launcher.status();
  for (const count of [status.activeRequests, status.observation.ownedRequests, status.observation.effects.pending, status.observation.cleanup.pending]) assert.equal(count, 0);
  const memory = process.memoryUsage();
  const result = { atMs: performance.now(), memory, heap: v8.getHeapStatistics(), code: v8.getHeapCodeStatistics(),
    spaces: v8.getHeapSpaceStatistics(), allocator: allocatorInfo(), mappings: mappings(),
    resources: process.getActiveResourcesInfo().sort(), status };
  // The last smaps line can be a slice retaining the entire read buffer through
  // legacy RegExp statics. Do not make the collector a persistent owner.
  /^$/.test('');
  assert.equal(RegExp.input, '');
  return result;
}
process.on('message', async message => {
  try {
    let result;
    if (message.op === 'start') {
      launcher = createNodeLauncher({ target: 'native', buildDir: message.buildDir, port: 0, maxConcurrentRequests: 16,
        maxDurationMs: 10000, maxRequestBodyBytes: 1024, secrets: message.secrets });
      result = { ...await launcher.start(), runtime: { v8: process.versions.v8, glibc: process.report.getReport().header.glibcVersionRuntime } };
    } else if (message.op === 'snapshot') result = await snapshot();
    else if (message.op === 'heap') result = v8.writeHeapSnapshot(message.file);
    else if (message.op === 'sample-start') {
      session = new inspector.Session(); session.connect();
      await post('HeapProfiler.startSampling', { samplingInterval: 16384, includeObjectsCollectedByMajorGC: false, includeObjectsCollectedByMinorGC: false });
      result = { samplingInterval: 16384, mode: 'surviving-sampled-allocations' };
    } else if (message.op === 'sample-stop') {
      const { profile } = await post('HeapProfiler.stopSampling');
      fs.writeFileSync(message.file, JSON.stringify(profile)); session.disconnect(); session = undefined; result = true;
    } else if (message.op === 'reclaim') {
      let flavorRead = false;
      global.gc({ type: 'major', execution: 'sync', get flavor() { flavorRead = true; return 'last-resort'; } });
      assert.equal(flavorRead, true, 'Runtime must recognize GC flavor');
      result = { type: 'major', execution: 'sync', flavor: 'last-resort' };
    } else if (message.op === 'close') result = await launcher.close();
    else if (message.op === 'trim') result = { released: allocator.trim() };
    else throw Error('Unknown attribution operation');
    process.send({ id: message.id, result });
  } catch (error) { process.send({ id: message.id, error: error.stack }); }
});
process.on('disconnect', () => process.exit());
