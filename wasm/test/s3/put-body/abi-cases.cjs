'use strict';
const assert = require('node:assert/strict');
// Framing is the last hostcall before the streaming send. Expiry there is
// still pre-dispatch and must not transfer either input or writer ownership.
function deadlineCases(tc, wasm, secrets, fastly, record) {
  const { endpoint, bucket, timeoutMs } = fastly.bindings.s3.objects;
  const { maxDurationMs } = fastly;
  assert(timeoutMs < maxDurationMs);
  for (const delayMs of [timeoutMs - 1, timeoutMs, timeoutMs + 1, maxDurationMs, maxDurationMs + 1]) {
    let framed = 0, dispatches = 0;
    const result = tc.executeFastlyNativePlatformCapabilities({ wasm }, {
      request: { method: 'POST', path: '/', body: 'abc', headers: [['content-length', '3'], ['x-object-key', 'proof']] },
      secrets, secretStore: fastly.bindings.secretStore,
      fixtures: { [endpoint + '/' + bucket + '/proof']: { status: 200, headers: { 'content-length': '0' }, body: '' } },
      hostcallDelayMs: { 'fastly_http_req.framing_headers_mode_set': delayMs },
      afterHostcall({ name }) {
        if (name === 'framing_headers_mode_set') framed++;
        if (name === 'send_async_streaming') dispatches++;
      }
    });
    assert.equal(framed, 1);
    assert.equal(result.monotonicMs, delayMs);
    assert.equal(dispatches, Number(delayMs < timeoutMs), 'framing delay ' + delayMs);
    assert.deepEqual(result.transportResources, { pendingRequests: 0, outboundRequests: 0 });
    assert.deepEqual(result.forwardingResources, { bodies: 0, responses: 0 });
    const inputCalls = result.trace.filter(x => x.module === 'fastly_http_body' && x.handle === 2);
    assert.equal(inputCalls.filter(x => x.name === 'close').length, 1);
    if (!dispatches) assert(!inputCalls.some(x => x.name === 'read'));
    const status = result.response.status;
    assert.equal(status, delayMs >= maxDurationMs ? 504 : 200);
    if (status === 200) assert.deepEqual(JSON.parse(result.response.body),
      dispatches ? { status: 'stored', byteLength: 3 } : { status: 'not-stored', reason: 'timeout' });
    record?.({ profile: 'fastly-native-abi', mode: 'framing-' + delayMs, status, dispatches });
  }
  // A correct timeout response alone cannot rule out late I/O. Delay the
  // actual readiness, release or failed acknowledgement hostcall and check
  // which operations the guest then starts on the claimed handles.
  for (const phase of ['input-ready', 'writer-ready', 'eof', 'input-close', 'ack-select', 'ack-poll']) {
    const ack = phase.startsWith('ack-');
    for (const delayMs of [timeoutMs - 1, timeoutMs, maxDurationMs]) {
      const mode = phase + '-' + delayMs;
      const expired = delayMs >= timeoutMs;
      let writer, inputRead = false, delayed = false;
      const result = tc.executeFastlyNativePlatformCapabilities({ wasm }, {
        request: { method: 'POST', path: '/', body: 'abc', headers: [['content-length', '3'], ['x-object-key', 'proof']] },
        secrets, secretStore: fastly.bindings.secretStore, traceBodyIo: true,
        fixtures: { [endpoint + '/' + bucket + '/proof']: {
          status: 200, headers: { 'content-length': '0' }, body: '', transportStatus: phase === 'ack-poll' ? 1 : 0
        } },
        asyncSelectFault: phase === 'ack-select' ? () => ({ status: 1 }) : undefined,
        afterHostcall({ module, name, args, result, trace, advance }) {
          if (name === 'send_async_streaming') writer = args[1];
          if (delayed) return;
          const input = module === 'fastly_http_body' && args[0] === 2;
          if (input && name === 'read') inputRead = true;
          if ((phase === 'input-ready' && name === 'is_ready' && args[0] === 2) ||
              (phase === 'writer-ready' && name === 'is_ready' && args[0] === writer && inputRead) ||
              (phase === 'eof' && input && name === 'read' && trace.at(-1).bytes === 0) ||
              (phase === 'input-close' && input && name === 'close') ||
              (phase === 'ack-select' && name === 'select' && result !== 0) ||
              (phase === 'ack-poll' && name === 'pending_req_poll_v2' && result !== 0)) {
            advance(delayMs);
            delayed = true;
          }
        }
      });
      assert(delayed, mode);
      assert.equal(result.outboundRequests.length, 1, mode);
      const io = result.trace.filter(x => x.module === 'fastly_http_body');
      assert.equal(io.filter(x => x.handle === 2 && x.name === 'close').length, 1, mode);
      for (const x of io) {
        if ((x.name === 'read' && x.handle === 2) || (x.name === 'write' && x.handle === writer))
          assert(x.now < timeoutMs, mode + ' late ' + x.name);
      }
      const finish = io.filter(x => x.handle === writer && ['close', 'abandon'].includes(x.name)).map(x => x.name);
      assert.deepEqual(finish, [expired && !ack ? 'abandon' : 'close'], mode);
      assert.deepEqual(result.forwardingResources, { bodies: 0, responses: 0 });
      assert.equal(result.transportResources.outboundRequests, 0);
      const status = result.response.status;
      assert.equal(status, delayMs === maxDurationMs ? 504 : 200, mode);
      if (status === 200) assert.deepEqual(JSON.parse(result.response.body),
        expired || ack ? { status: 'unknown', reason: expired ? 'timeout' : 'transport' } : { status: 'stored', byteLength: 3 }, mode);
      record?.({ profile: 'fastly-native-abi', mode, status, finish });
    }
  }
}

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
module.exports = { abiCases, deadlineCases };
