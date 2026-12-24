'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { compileCanonicalSource } = require('../../packages/compiler/src/canonical-api-compiler');
const { buildCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan');
const { buildCanonicalSchemaBundle } = require('../../packages/schema-json/src/compiler/canonical-schema-codecs');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const mock = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');
const { createConditionalKvAuthority } = require('../../../packages/provider-fastly/src/testing/conditional-kv-host');
const codec = require('../../../packages/runtime/src/host');
const fileName = path.join(__dirname, '../kv/list-delete/consumer.ts');
function compile(source = fs.readFileSync(fileName, 'utf8')) {
  const compiled = compileCanonicalSource(source, { fileName, strict: false, schemaBundle: buildCanonicalSchemaBundle([], { maxBytes: 262144 }) });
  return platform.compileFastlyNativePlatformCapabilitiesPlan(buildCanonicalNativePlan(compiled), { cwd: path.resolve(__dirname, '../../..'), bindings: { kv: { catalog: 'catalog' } } });
}
function main() {
  const native = compile(); let count = 0;
  assert.equal(native.manifest.policy.javascriptRuntime, false);
  for (const name of ['list', 'list_wait', 'delete', 'delete_wait']) assert.ok(native.inspection.imports.some(x => x.module === 'fastly_kv_store' && x.name === name));
  const authority = createConditionalKvAuthority(); authority.stores.set('catalog', new Map());
  // Final Wasm imports must follow the selected operation. Adding list/delete
  // cannot require their hostcalls in an existing read/write-only application.
  for (const [expression, imports, status] of [
    ["getVersioned('missing')", ['lookup', 'lookup_wait_v2', 'open'], 'not-found'],
    ["insertIfAbsent('created', null)", ['insert', 'insert_wait', 'open'], 'stored'],
    ["compareAndSwap('missing', 'fastly-kv-v1:0000000000000000', null)", ['insert', 'insert_wait', 'open'], 'conflict'],
    ["delete('missing')", ['delete', 'delete_wait', 'open'], 'not-found'],
    ["list({limit:1,prefix:'missing/'})", ['list', 'list_wait', 'open'], 'listed']
  ]) {
    const selected = compile(`export default async function h(ctx) { const result = await ctx.kv('catalog').${expression}; return ctx.json(result); }`);
    assert.deepEqual(selected.inspection.imports.filter(x => x.module === 'fastly_kv_store').map(x => x.name).sort(), imports.sort());
    const result = mock.executeFastlyNativePlatformCapabilities(selected, { conditionalKv: { authority } });
    assert.equal(result.response.status, 200); assert.equal(JSON.parse(result.response.body).status, status); count++;
  }
  authority.stores.get('catalog').clear();
  function run(command, onCall = () => {}) {
    const calls = [];
    const result = mock.executeFastlyNativePlatformCapabilities(native, {
      request: { method: 'POST', body: JSON.stringify(command) },
      conditionalKv: { authority, onCall(stage, detail) { calls.push({ stage, detail }); return onCall(stage, detail); } }
    });
    assert.equal(result.response.status, 200); assert.equal(result.kvEvidence.bodyFixtures.size, 0);
    count++; return { body: JSON.parse(result.response.body), calls, result };
  }
  const list = (options = { limit: 2 }, fault) => run({ operation: 'list', options }, fault);
  const del = (key, fault) => run({ operation: 'delete', key }, fault);
  assert.deepEqual(list().body, { status: 'listed', keys: [], cursor: null });
  for (const key of ['item/a', 'item/b', 'item/雪', 'other']) authority.seed('catalog', key, codec.encodeConditionalKvValue(null));
  const first = list({ limit: 2, prefix: 'item/' });
  assert.deepEqual(first.body.keys, ['item/a', 'item/b']); assert.equal(typeof first.body.cursor, 'string');
  assert.equal(first.calls.filter(x => x.stage === 'list').length, 1);
  const final = list({ limit: 2, prefix: 'item/', cursor: first.body.cursor });
  assert.deepEqual(final.body, { status: 'listed', keys: ['item/雪'], cursor: null });
  assert.deepEqual(list({ limit: 2, prefix: 'missing/' }).body, { status: 'listed', keys: [], cursor: null });
  assert.deepEqual(list({ limit: 100, prefix: '' }).body.keys, ['item/a', 'item/b', 'item/雪', 'other']);
  assert.deepEqual(list({ limit: 1, cursor: 'opaque-invalid' }).body, { status: 'failed', reason: 'invalid-cursor' });
  for (const options of [undefined, {}, { limit: 0 }, { limit: 101 }, { limit: 1.5 }, { limit: '1' }, { limit: 1, extra: true }, { limit: 1, prefix: '\ud800' }]) {
    const r = run({ operation: 'list', options }); assert.deepEqual(r.body, { status: 'failed', reason: 'invalid-options' }); assert.equal(r.calls.some(x => x.stage === 'open'), false);
  }
  for (const cursor of ['', '\ud800', 'x'.repeat(8193)]) assert.deepEqual(list({ limit: 1, cursor }).body, { status: 'failed', reason: 'invalid-cursor' });
  assert.deepEqual(del('item/a').body, { status: 'deleted' });
  assert.deepEqual(del('item/a').body, { status: 'not-found' });
  assert.deepEqual(del('absent').body, { status: 'not-found' });
  for (const key of ['', '\ud800', 'x'.repeat(1025), '.']) {
    const r = del(key); assert.deepEqual(r.body, { status: 'not-deleted', reason: 'invalid-key' }); assert.equal(r.calls.some(x => x.stage === 'delete'), false);
  }
  const faultAt = (stage, fault) => s => s === stage ? fault : undefined;
  for (const [operation, success, rejected] of [['delete', 'unknown', 'not-deleted'], ['list', 'failed', 'failed']]) {
    const invoke = fault => operation === 'delete' ? del('other', fault) : list({ limit: 1 }, fault);
    assert.deepEqual(invoke(faultAt('open', { status: 10 })).body, { status: operation === 'delete' ? 'not-deleted' : 'failed', reason: 'configuration' });
    assert.deepEqual(invoke(faultAt(operation, { status: 1 })).body, { status: success, reason: 'transport' });
    assert.deepEqual(invoke(faultAt(operation, { readyDelayMs: 10001 })).body, { status: success, reason: 'timeout' });
    assert.deepEqual(invoke(faultAt(operation + '_wait', { status: 1 })).body, { status: success, reason: 'transport' });
    assert.deepEqual(invoke(faultAt(operation + '_wait', { kvError: 7 })).body, { status: rejected, reason: 'throttled' });
    assert.deepEqual(invoke(faultAt(operation + '_wait', { kvError: 4 })).body, { status: success, reason: 'protocol' });
  }
  // Small lists share the point-read buffer. Cross its boundary in the
  // middle of a UTF-8 key, then exercise the envelope limit and overflow.
  const scratch = 65560 + 1;
  const prefix = '{"data":["', suffix = '雪"],"meta":{"limit":1}}';
  const split = prefix.padStart(scratch - 1) + suffix;
  const grown = list({ limit: 1 }, faultAt('list_wait', { wire: split }));
  assert.deepEqual(grown.body, { status: 'listed', keys: ['雪'], cursor: null });
  // The ABI fixture returns at most 65536 bytes per call. Expect the full
  // chunk, the rest of the first buffer, the expanded suffix and EOF.
  const afterWait = grown.calls.slice(grown.calls.findIndex(x => x.stage === 'list_wait') + 1);
  assert.equal(afterWait.filter(x => x.stage === 'body_read').length, 4);
  assert.equal(grown.calls.filter(x => x.stage === 'body_close').length, 1);
  const empty = '{"data":[],"meta":{"limit":1}}';
  for (const bytes of [scratch - 1, scratch, 262144, 262145]) {
    const r = list({ limit: 1 }, faultAt('list_wait', { wire: empty.padEnd(bytes) }));
    assert.deepEqual(r.body, bytes > 262144 ? { status: 'failed', reason: 'too-large' } :
      { status: 'listed', keys: [], cursor: null });
    assert.equal(r.calls.filter(x => x.stage === 'body_close').length, 1);
  }
  let reads = 0, readingList = false;
  const interrupted = list({ limit: 1 }, stage => {
    if (stage === 'list_wait') { readingList = true; return { wire: split }; }
    if (readingList && stage === 'body_read' && ++reads === 3) return { status: 1 };
  });
  assert.deepEqual(interrupted.body, { status: 'failed', reason: 'transport' });
  assert.equal(interrupted.calls.filter(x => x.stage === 'body_close').length, 1);
  for (const [wire, reason] of [
    ['{"data":["item/b"],"meta":{"limit":1}}', null],
    ['{"data":[],"meta":{"limit":1,"prefix":null,"next_cursor":null,"consistency":null}}', null],
    ['{"data":[],"meta":{"limit":1,"consistency":"strong"}}', null],
    ['{"data":[],"meta":{"limit":1,"consistency":"eventual"}}', 'protocol'],
    ['{"data":[],"data":[],"meta":{"limit":1}}', 'protocol'],
    ['{"data":["x","x"],"meta":{"limit":1}}', 'protocol'],
    ['{"data":[],"meta":{"limit":1,"next_cursor":""}}', 'protocol'],
    ['{"data":[],"meta":{"limit":2}}', 'protocol'],
    ['{"data":["' + 'x'.repeat(1025) + '"],"meta":{"limit":1}}', 'protocol'],
    [Buffer.from([255]), 'protocol'], [' '.repeat(262145), 'too-large']
  ]) {
    const r = list({ limit: 1 }, faultAt('list_wait', { wire }));
    assert.equal(r.body.status, reason ? 'failed' : 'listed'); if (reason) assert.equal(r.body.reason, reason);
    assert.equal(r.calls.filter(x => x.stage === 'body_close').length, 1);
  }
  for (const [stage, fault, reason] of [['list_wait', { bodyDelayMs: 10001 }, 'timeout'], ['body_read', { status: 1 }, 'transport'], ['body_read', { written: 262146 }, 'protocol']]) {
    const r = list({ limit: 1 }, faultAt(stage, fault)); assert.deepEqual(r.body, { status: 'failed', reason });
    assert.equal(r.calls.filter(x => x.stage === 'body_close').length, 1);
  }
  const parallel = run({ operation: 'parallel', key: 'item/b', options: { limit: 1 } });
  assert.deepEqual([parallel.body.first.status, parallel.body.second.status].sort(), ['deleted', 'not-found']);
  assert.equal(parallel.result.kvEvidence.pending.size, 0);
  const longPrefix = '雪'.repeat(340);
  for (let i = 0; i < 101; i++) authority.seed('catalog', longPrefix + String(i).padStart(4, '0'), codec.encodeConditionalKvValue(null));
  const maximum = list({ limit: 100, prefix: longPrefix });
  assert.equal(maximum.body.keys.length, 100); assert.ok(maximum.body.keys.every(key => Buffer.byteLength(key) === 1024));
  assert.equal(maximum.calls.filter(x => x.stage === 'list').length, 1);
  const last = list({ limit: 100, prefix: longPrefix, cursor: maximum.body.cursor });
  assert.deepEqual(last.body, { status: 'listed', keys: [longPrefix + '0100'], cursor: null });
  assert.deepEqual(del(longPrefix + '0100').body, { status: 'deleted' });
  console.log(`ok - ${count} Fastly Native KV list/delete final-Wasm scenarios (enforcing ABI host; no deployed claim)`);
  return native;
}
if (require.main === module) main();
module.exports = { main, compile };
