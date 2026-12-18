'use strict';
const assert = require('node:assert/strict');
function abiCases(tc, wasm, secrets, cap, record) {
  const bytes = Buffer.alloc(16385, 0xfe);
  const key = 'a %/b';
  const url = 'https://objects.example.invalid/o1-fixture/a%20%25/b';
  function trial({ fixture, options, body = bytes, length = bytes.length }, observe) {
    let dispatches = 0;
    const result = tc.executeFastlyNativePlatformCapabilities(
      { wasm },
      {
        request: {
          method: 'POST',
          path: '/',
          body,
          headers: [
            ['content-length', String(length)],
            ['x-object-key', key]
          ]
        },
        secretStore: 'app_secrets',
        secrets,
        fixtures: { [url]: { status: 200, body: '', headers: { 'content-length': '0' }, ...fixture } },
        bodyWriteChunkBytes: 997,
        ...options,
        afterHostcall(call) {
          if (call.name === 'send_async_streaming') dispatches++;
          observe?.(call);
        }
      }
    );
    assert.deepEqual(result.forwardingResources, { bodies: 0, responses: 0 });
    assert.equal(result.transportResources.outboundRequests, 0);
    assert(result.transportResources.pendingRequests <= 1);
    const sends = result.trace.filter((x) => x.name === 'send_downstream').length;
    assert.equal(sends, 1);
    return {
      value: JSON.parse(result.response.body),
      dispatches,
      reads: result.trace.filter((x) => x.name === 'read' && x.handle === 2).length,
      downstreamResponses: sends,
      pendingAtReturn: result.transportResources.pendingRequests
    };
  }
  function recovery() {
    const row = trial({});
    assert.deepEqual(row.value, { status: 'stored', byteLength: bytes.length });
    assert.equal(row.dispatches, 1);
  }
  for (const [mode, input, status, reason] of [
    ['limit', { length: cap + 1 }, 'not-stored', 'too-large'],
    ['short', { length: bytes.length + 1 }, 'unknown', 'protocol'],
    ['long', { length: bytes.length - 1 }, 'unknown', 'protocol'],
    ['send-error', { fixture: { sendStatus: 1 } }, 'unknown', 'transport'],
    ['writer-stall', { options: { uploadReadyDelayMs: 3000 } }, 'unknown', 'timeout'],
    ['ack-loss', { fixture: { neverHeaders: true } }, 'unknown', 'timeout'],
    [
      'duplicate-length',
      {
        fixture: {
          headers: [
            ['content-length', '0'],
            ['content-length', '0']
          ]
        }
      },
      'unknown',
      'protocol'
    ],
    ...[
      [200, 'unknown', 'protocol'],
      [403, 'not-stored', 'not-authorized'],
      [408, 'unknown', 'timeout'],
      [429, 'not-stored', 'throttled'],
      [503, 'unknown', 'unavailable'],
      [307, 'unknown', 'protocol']
    ].map(([code, outcome, why]) => [
      'early-' + code,
      { fixture: { earlyResponse: true, status: code } },
      outcome,
      why
    ])
  ]) {
    const row = trial(input);
    assert.equal(row.value.status, status, mode);
    assert.equal(row.value.reason, reason, mode);
    assert.equal(row.dispatches, mode === 'limit' ? 0 : 1, mode);
    if (mode === 'limit' || mode.startsWith('early-')) assert.equal(row.reads, 0, mode);
    recovery();
    record({ profile: 'fastly-native-abi', mode, ...row, recovered: true });
  }
  let expired = false;
  const timeout = trial({}, (call) => {
    if (!expired && call.module === 'fastly_http_resp' && call.name === 'close') {
      expired = true;
      call.advance(1200);
    }
  });
  assert(expired);
  assert.equal(timeout.value.reason, 'timeout');
  assert.equal(timeout.value.status, 'unknown');
  recovery();
  record({ profile: 'fastly-native-abi', mode: 'expiry-during-cleanup', ...timeout, recovered: true });
  for (const phase of ['before-read', 'during-write', 'after-upload']) {
    const ctl = new AbortController();
    let fired = false;
    assert.throws(
      () =>
        trial({ options: { signal: ctl.signal } }, (call) => {
          assert(!fired, 'host work continued after disconnect');
          if (
            (phase === 'before-read' && call.name === 'send_async_streaming') ||
            (phase === 'during-write' && call.name === 'write') ||
            (phase === 'after-upload' &&
              call.module === 'fastly_http_body' &&
              call.name === 'close' &&
              call.args[0] !== 2)
          ) {
            fired = true;
            ctl.abort(Error('fixture-disconnect'));
          }
        }),
      /fixture-disconnect/
    );
    assert(fired);
    recovery();
    record({ profile: 'fastly-native-abi', mode: 'disconnect-' + phase, recovered: true });
  }
}
module.exports = { abiCases };
