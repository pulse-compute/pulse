'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const compiler = require('../../packages/compiler/src/canonical-project-compiler');
const { buildCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan');
const contract = require('../../packages/contracts/src/provider/host-extension');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const { executeFastlyNativePlatformCapabilities: execute } = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');
const fixture = require('../support/cache-text-fixture.cjs')(null, true);
const { origin } = require('../qualification/cache/routes.cjs');

function compile() {
  const file = path.join(fixture.root, 'app.ts');
  fs.copyFileSync(path.resolve(__dirname, '../qualification/cache/operators/app.ts'), file);
  const compiled = compiler.compileCanonicalProject(file, {
    rootDir: fixture.root, workspaceRoot: path.resolve(__dirname, '../../..'), packageDirs: [fixture.pkg], strict: true
  });
  const plan = buildCanonicalNativePlan(compiled, { reporting: 'info' });
  const options = { maxDurationMs: 1000, realizationArtifacts: compiler.packageRealizationArtifactsForCompiled(compiled) };
  const rows = adapter.policy(adapter.select(plan, options), []).contributions;
  const returningSha256 = 'd9166014355131a01f010d8872df9695e69706276d13ad4a269b24fe99e5a9ae';
  assert.equal(contract.returning.grant(rows), returningSha256);
  const bindings = { returningSha256, backends: { [origin]: 'origin' }, logEndpoint: 'cache-ops' };
  return platform.compileFastlyNativePlatformCapabilitiesPlan(plan, { ...options, bindings });
}

const { counters } = require('../qualification/cache/operators/counters.cjs');
const key = 'px:canary-tenant:item:audience:html:r1:v1:utf8';
const payload = 'edition·' + key + '·✓';
const access = 'canary-credential';
const poison = 'https://private.test/secret?key=canary';
const counts = counters();
let cases = 0;

function check(native, o, status, sequence, events) {
  const mode = o.mode ?? 'enabled';
  const policy = (code, winner, mode) => ({
    status: code, headers: { 'x-winner': winner, ...(mode ? { 'x-cache-mode': mode } : {}) }
  });
  const calls = [], lines = [];
  const cached = Buffer.from(o.hit ?? '');
  let body;
  const result = execute(native, {
    request: { path: '/page', headers: { 'x-access': access, 'x-winner': poison, 'x-cache-mode': 'enabled' } },
    fixtures: {
      [origin+'/current']: policy(o.current ?? 200, o.key ?? key, mode),
      [origin+'/verify']: policy(o.verify ?? 200, o.winner ?? key, o.recheckMode ?? mode),
      [origin+'/value']: { status: o.status ?? 200, body: o.text ?? payload, delayMs: o.delay ?? 0 }
    },
    clockUnixSeconds: 100,
    allowHandledFetchDeadlineError: true,
    hostcallDelayMs: { 'fastly_cache.get_state': o.wait ?? 0 },
    afterHostcall({ name, trace }) {
      if (name === 'send_async') calls.push(trace.at(-1).url.slice(origin.length+1));
    },
    logWriteFailure: o.logFailure,
    onLogWrite(message) { lines.push(message); },
    attachReturningHost({ imports, writeU32, readUtf8, view, alloc, bodies, bodyBytes }) {
      function open(out) {
        body = alloc('body');
        bodies.set(body, { bytes: cached, writes: [], readOffset: 0, fixture: {} });
        writeU32(out, body);
        return 0;
      }
      imports.fastly_cache = {
        transaction_lookup(ptr, n, mask, opts, out) {
          assert(readUtf8(ptr,n) === 'pulse:ct1:' + key);
          calls.push('lookup');
          writeU32(out, 910);
          return o.lookupError ? 1 : 0;
        },
        get_state(h, out) { writeU32(out, o.hit !== undefined ? 3 : o.stale ? 4 : 8); return 0; },
        get_length(h, out) { view().setBigUint64(out, BigInt(cached.length), true); return 0; },
        get_body(h, mask, opts, out) { calls.push('read'); return open(out); },
        transaction_insert(h, mask, opts, out) { calls.push('insert'); return o.insertError ? 1 : open(out); },
        transaction_cancel() { calls.push('cancel'); return o.cancelError ? 1 : 0; },
        close() { calls.push('close'); return o.closeError ? 1 : 0; }
      };
      const io = imports.fastly_http_body;
      const close = io.close;
      io.close = h => {
        if (h === body) {
          if (o.hit === undefined) assert(bodyBytes(h).equals(Buffer.from(payload)));
          calls.push('body-close');
          body = undefined;
        }
        return close(h);
      };
    }
  });
  assert.equal(calls.join(' '), sequence);
  assert.equal(result.response.status, status);
  assert.equal(result.trace.filter(x => x.name === 'send_downstream').length, 1);
  assert.equal(result.instance.exports.pulse_fastly_returning_cleanup_failed(), Number(!!(o.cancelError || o.closeError)));
  if (status === 200) {
    assert(result.response.body === payload);
    assert(result.response.headers.some(([k,v]) => k === 'cache-control' && v === 'private, no-store'));
  } else assert(!result.response.body.includes(key) && !result.response.body.includes(poison));
  assert(result.logs.every(l => l.endpoint === 'cache-ops'));
  const diagnostics = JSON.stringify({ lines, logs: result.logs });
  for (const secret of [key, payload, access, poison, origin, 'pulse:ct1:', '<>']) assert(!diagnostics.includes(secret));
  assert.deepEqual(lines, events.map(event => '[pulse:info] cache.v1 ' + event + '\n'));
  for (const line of lines) assert(counts.observe(line));
  cases++;
}

try {
  const native = compile();
  const hit = 'current lookup read body-close close verify';
  const direct = 'current value verify';
  const miss = 'current lookup value verify';
  const cancel = miss + ' cancel close';
  check(native, {}, 200, miss + ' insert body-close close', ['miss','fill']);
  check(native, { hit: payload, wait: 49 }, 200, hit, ['hit']);
  check(native, { hit: payload, wait: 50 }, 200, hit, ['wait','hit']);
  check(native, { current: 403 }, 403, 'current', []);
  check(native, { key: '' }, 403, 'current', []);
  check(native, { hit: poison }, 502, 'current lookup read body-close close', ['error']);
  check(native, { hit: payload, verify: 403, wait: 100 }, 403, hit, ['wait']);
  check(native, { hit: payload, winner: key+'2' }, 409, hit, []);
  check(native, { hit: payload, recheckMode: 'off' }, 409, hit, []);
  check(native, { verify: 403 }, 403, cancel, ['miss','cleanup']);
  check(native, { winner: key+'2' }, 409, cancel, ['miss','cleanup']);
  check(native, { recheckMode: 'off' }, 409, cancel, ['miss','cleanup']);
  check(native, { status: 500 }, 502, cancel, ['miss','cleanup','error']);
  check(native, { text: poison }, 502, cancel, ['miss','cleanup','error']);
  check(native, { verify: 403, cancelError: true }, 403, cancel, ['miss','cleanup','cleanup-error']);
  check(native, { lookupError: true }, 503, 'current lookup', ['error']);
  check(native, { insertError: true }, 503, miss + ' insert close', ['miss','error']);
  check(native, { stale: true }, 200, 'current lookup close value verify', ['bypass']);
  for (const mode of ['off', '', 'unknown']) check(native, { mode }, 200, direct, ['bypass']);
  check(native, { mode: 'off', verify: 403 }, 403, direct, ['bypass']);
  check(native, { mode: 'off', text: poison }, 502, 'current value', ['bypass','error']);
  check(native, { mode: 'off', status: 500 }, 502, 'current value', ['bypass','error']);
  check(native, { hit: payload, logFailure: true }, 200, hit, []);
  check(native, { delay: 1200, closeError: true }, 504, 'current lookup value cancel close', ['miss']);
  check(native, { wait: 1200, hit: payload }, 504, 'current lookup close', []);
  check(native, { mode: 'off', winner: key+'2' }, 409, direct, ['bypass']);
  check(native, { hit: payload, closeError: true }, 503, 'current lookup read body-close close', ['error']);
  for (const invalid of [null, {}, 'x'.repeat(4096), '[pulse:info] cache.v1 unknown\n',
    '[pulse:info] cache.v1 hit\n' + access, '[pulse:info] cache.v1 hit', '[pulse:info] cache.v1 miss\n\n'])
    assert.equal(counts.observe(invalid), false);
  assert.deepEqual(counts.snapshot(), {
    hit: 2, miss: 9, wait: 2, fill: 1, bypass: 8, error: 8, cleanup: 6, 'cleanup-error': 1
  });
  require('node:child_process').execFileSync(process.execPath, [require.resolve('../qualification/cache/hosted/assert.cjs')]);
  console.log('ok -', cases, 'Fastly Native operator cases and QA driver redaction (synthetic)');
  if (require.main === module && process.env.PULSE_VICEROY_BIN)
    require('../qualification/cache/operators/local.cjs')(native.wasm).catch(error => { console.error(error); process.exitCode = 1; });
} finally { fixture.close(); }
