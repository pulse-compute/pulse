'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { compileCanonicalSource, loadCanonicalModule } = require('../../packages/compiler/src/canonical-api-compiler');
const { buildCanonicalNativePlan, validateCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan');
const { compileCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-compiler');
const { executeCanonicalNativeModule } = require('../../packages/host-runtime/src/runtime/canonical-native-host');
const { normalizeSchemaRegistry } = require('../../packages/contracts/src/schema-json/registry');
const { buildCanonicalSchemaBundle, createCanonicalSchemaCodecs } = require('../../packages/schema-json/src/compiler/canonical-schema-codecs');
const node = require('../../../packages/provider-node/src/runtime/canonical-api-runtime');
const fastly = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const { executeFastlyNativePlatformCapabilities } = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');
const { executeNodeJavascriptApplication } = require('../../../packages/provider-node/src/javascript/runtime-host');
const { executeFastlyJavascriptApplication } = require('../../../packages/provider-fastly/src/javascript/runtime-host');

const origin = 'https://origin.test';
const url = origin + '/user';
const other = origin + '/limited';
const options = { cwd: path.resolve(__dirname, '../../..'), emitWat: false,
  requirePlatformCapability: false, bindings: { backends: { [origin]: 'origin' } } };
const source = { file: 'status.ts', line: 1, column: 1 };
const schemaBundle = buildCanonicalSchemaBundle(normalizeSchemaRegistry({ source, schemas: [{
  id: 'app.User', typeName: 'User', source, root: { kind: 'object', fields: [
    { name: 'id', required: true, value: { kind: 'string' } }
  ] }
}] }));
const schemaCodecs = createCanonicalSchemaCodecs(schemaBundle.registry);
const user = { id: '7' };
const valid = { status: 201, body: JSON.stringify(user), headers: [['content-type', 'application/json']] };
const limited = { status: 429, body: 'rate limited', headers: [['content-type', 'text/plain']] };
const accepted = { status: 201, value: user };
const skipped = { status: 429, value: null };
const fulfilled = (value, elapsedMs) => ({ status: 'fulfilled', value, elapsedMs });
const rejected = (code, elapsedMs) => ({ status: 'rejected', error: { code }, elapsedMs });

function compile(body) {
  const src = `export default async function handler(ctx) { ${body} return ctx.json(result) }`;
  const compiled = compileCanonicalSource(src, { schemaBundle, strict: false });
  const plan = buildCanonicalNativePlan(compiled);
  const wasm = compileCanonicalNativePlan(plan, options);
  const edge = fastly.compileFastlyNativePlatformCapabilitiesPlan(plan, options);
  const handler = Function(src.replace('export default ', '') + ';return handler')();
  return { compiled, plan, wasm, edge, handler };
}

function admission() {
  for (const strict of [false, true]) {
    for (const [arg, code] of [
      ['', 'PULSE_SCHEMA_REQUIRED'], ["'app.Unknown'", 'PULSE_CANONICAL_SCHEMA_MISSING'],
      ["''", 'PULSE_CANONICAL_SCHEMA_MISSING'], ['ctx.req.url', 'PULSE_CANONICAL_SCHEMA_ID_LITERAL_REQUIRED'],
      ["'app.User','app.User'", 'PULSE_CANONICAL_DECODER_ARGUMENTS_UNSUPPORTED']
    ]) {
      const src = `export default async function handler(ctx) {
        const result = await ctx.fetch('${url}').jsonWithStatus(${arg}); return ctx.text('ok')
      }`;
      for (const target of ['javascript', 'native']) {
        assert.throws(() => compileCanonicalSource(src, { schemaBundle, strict, target }),
          err => err.diagnostics?.some(d => d.code === code), arg);
      }
    }
  }
}

function webFixture(fixtures, sent) {
  const streams = [];
  const samples = [10, fixtures[url].neverHeaders ? 510 : 14, 19, 50];
  const fetchClock = { now: () => samples.shift() ?? 50 };
  const fetchImplementation = async (address, { signal }) => {
    sent.push(address);
    const fixture = fixtures[address];
    if (fixture.neverHeaders) {
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }
    if (fixture.transportStatus) throw Error('transport unavailable');
    if (fixture.status === 204) return new Response(null, fixture);
    const stats = { pulls: 0, cancels: 0 };
    streams.push({ address, stats });
    const stream = new ReadableStream({
      pull(controller) {
        if (stats.pulls++ === 0) controller.enqueue(new TextEncoder().encode(fixture.body));
        else controller.close();
      },
      cancel() { stats.cancels++; }
    }, { highWaterMark: 0 });
    return new Response(stream, fixture);
  };
  return { fetchImplementation, fetchClock, streams };
}

const targets = ['node-js', 'fastly-js', 'generator', 'node-native', 'fastly-native'];
async function run(build, target, fixtures, expected, invalid = false) {
  const sent = [];
  const web = webFixture(fixtures, sent);
  const opts = { schemaCodecs, bindings: options.bindings, fetchImplementation: web.fetchImplementation, fetchClock: web.fetchClock };
  const label = target + ' ' + Object.values(fixtures).map(f => f.status).join('/');
  let body;
  try {
    if (target === 'fastly-native') {
      const execution = executeFastlyNativePlatformCapabilities(build.edge, {
        fixtures, onOutboundRequest: r => sent.push(r.url), allowHandledTransportError: true
      });
      body = execution.response.body;
      const closed = execution.trace.filter(t => t.module === 'fastly_http_body' && t.name === 'close');
      assert.equal(closed.length, Object.values(fixtures).filter(f => !f.transportStatus && !f.neverHeaders).length, label);
      if (fixtures[url].status === 429) assert(!execution.trace.some(t => t.module === 'fastly_http_body' && t.name === 'read'));
    } else if (target.endsWith('-js')) {
      const execute = target === 'node-js' ? executeNodeJavascriptApplication : executeFastlyJavascriptApplication;
      const response = await execute(build.handler, new Request('https://app.test/'), opts);
      assert.equal(response.status, invalid ? 500 : 200, label);
      if (invalid) return;
      body = await response.text();
    } else {
      const result = target === 'generator'
        ? await node.executeCanonicalProgram(loadCanonicalModule(build.compiled), opts)
        : await executeCanonicalNativeModule(build.wasm, { ...opts, providerAdapter: node.createNodeProviderAdapter(opts) });
      body = result.response.body;
    }
  } catch (error) {
    if (!invalid || error.code === 'ERR_ASSERTION') throw error;
    if (target === 'fastly-native') assert.equal(error.detail?.lastError, invalid, label);
    else assert.match(error.code, /^PULSE_(SCHEMA|BODY|JSON)/, label);
    return;
  } finally {
    assert.deepEqual(sent.sort(), Object.keys(fixtures).sort(), label + ' dispatch count');
    for (const { address, stats } of web.streams) {
      if (fixtures[address].status === 429) assert.deepEqual(stats, { pulls: 0, cancels: 1 }, label);
    }
  }
  assert(!invalid, label + ' invalid body succeeded');
  assert.deepEqual(JSON.parse(body), expected, label);
}

async function main() {
  admission();
  const direct = compile(`const result = await ctx.fetch('${url}').jsonWithStatus('app.User');`);
  for (const args of [[], [{ kind: 'literal', value: 'app.Missing', valueKind: 'string' }]]) {
    const forged = structuredClone(direct.plan);
    forged.effects[0].result.decoder.arguments = args;
    assert.throws(() => validateCanonicalNativePlan(forged), /validation failed/);
  }
  for (const target of targets) {
    await run(direct, target, { [url]: valid }, accepted);
    await run(direct, target, { [url]: limited }, skipped);
    console.log('ok direct', target);
  }
  const http = require('../../../packages/provider-fastly/src/build/native-http-effects');
  const httpHost = require('../../../packages/provider-fastly/src/testing/native-http-effects-host');
  const httpWasm = http.compileFastlyNativeHttpEffectsPlan(direct.plan, options);
  for (const [fixture, expected] of [[valid, accepted], [limited, skipped]]) {
    const result = httpHost.executeFastlyNativeHttpEffects(httpWasm, { fixtures: { [url]: fixture } });
    assert.equal(result.outboundRequests.length, 1);
    assert.deepEqual(JSON.parse(result.response.body), expected);
    assert.equal(result.trace.filter(t => t.module === 'fastly_http_body' && t.name === 'close').length, 1);
  }
  const timed = compile(`const result = await ctx.fetch('${url}', { errors: 'collect', timing: true, timeoutMs: 500 }).jsonWithStatus('app.User');`);
  for (const target of targets) {
    const edge = target === 'fastly-native';
    await run(timed, target, { [url]: { ...limited, delayMs: 4, bodyDelayMs: 90 } }, fulfilled(skipped, 4));
    await run(timed, target, { [url]: { ...valid, delayMs: 4, bodyDelayMs: 5 } }, fulfilled(accepted, 9));
    await run(timed, target, { [url]: { ...valid, transportStatus: 1 } }, rejected('PULSE_FETCH_NETWORK', edge ? 0 : 4));
    await run(timed, target, { [url]: { ...valid, neverHeaders: true } }, rejected('PULSE_FETCH_TIMEOUT', 500));
    // Fastly Native distinguishes JSON syntax (1004) from schema and bound errors (1005).
    for (const [patch, code] of [
      [{ body: '{' }, 1004], [{ status: 204, body: '' }, 1004], [{ body: '{"id":3}' }, 1005],
      [{ headers: [['content-type', 'text/plain']] }, 1005], [{ body: 'x'.repeat(70000) }, 1005]
    ]) {
      await run(timed, target, { [url]: { ...valid, ...patch } }, undefined, code);
    }
    console.log('ok timed, collected and invalid 2xx', target);
  }
  const grouped = compile(`const result = await ctx.parallel({
    success: ctx.fetch('${url}', { timing: true }).jsonWithStatus('app.User'),
    limited: ctx.fetch('${other}', { errors: 'collect' }).jsonWithStatus('app.User')
  });`);
  for (const target of targets) {
    const success = fulfilled(accepted, 9);
    const primary = { ...valid, delayMs: 4, bodyDelayMs: 5 };
    await run(grouped, target, { [url]: primary, [other]: limited }, { success, limited: { status: 'fulfilled', value: skipped } });
    await run(grouped, target, { [url]: primary, [other]: { ...limited, transportStatus: 1 } },
      { success, limited: { status: 'rejected', error: { code: 'PULSE_FETCH_NETWORK' } } });
    console.log('ok grouped', target);
  }
}
module.exports = main;
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
