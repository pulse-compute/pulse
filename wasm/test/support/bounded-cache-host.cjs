'use strict';
const assert = require('node:assert/strict');
const { executeFastlyNativePlatformCapabilities: execute } = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');
const ms = 1000000n;

// A pending waiter and an acquired transaction deliberately have different
// identities. The simulated leader changes state only inside select.
module.exports = function check(native, options, status, text, expected) {
  const { path = '/page', leader, prior = 0, dispatch = 0, value = 'Featured' } = options;
  const events = [];
  let clockReads = 0;
  let pending = false, acquired = false, body, owner = false, writer = false, published;
  let writes = 0;
  let state = leader ? 'waiting' : 'owner', now = 0n, trace, stalled = false;
  const event = name => {
    events.push(name);
    if (!stalled && options.stall === name) {
      now += BigInt(options.stallMs ?? 2000) * ms;
      stalled = true;
    }
    return options.fail?.includes(name) ? 1 : 0;
  };
  const run = () => execute(native, {
    fixtures: options.fixtures,
    request: { path, headers: { 'x-case': 'r1', ...options.headers } },
    monotonicClock() {
      clockReads++;
      if (options.clockError && events.at(-1) === options.clockError) return { status: 1 };
      return { nanoseconds: now };
    },
    afterHostcall({ module, name }) {
      if (module === 'fastly_http_req' && name === 'uri_get') now += BigInt(prior) * ms;
    },
    attachReturningHost(host) {
      const { imports, view, writeU32, readUtf8, alloc, bodies, bodyBytes } = host;
      trace = host.trace;
      function consume(h) {
        assert.equal(h, 910);
        assert(pending);
        pending = false;
      }
      function transaction(h) {
        assert.equal(h, 920);
        assert(acquired);
      }
      function open(out, writing) {
        assert.equal(body, undefined);
        writer = writing;
        body = alloc('body');
        bodies.set(body, { bytes: Buffer.from(writing ? '' : value), writes: [], readOffset: 0, fixture: { chunkBytes: 3 } });
        writeU32(out, body);
        return 0;
      }
      // A failed call may leave a plausible output. It grants no ownership.
      function receive(name, out, handle) {
        if (options.unwritten !== name) writeU32(out, options.invalid === name ? -2 : handle);
        return event(name);
      }
      imports.fastly_cache = {
        transaction_lookup_async(ptr, n, mask, opts, out) {
          assert.equal(readUtf8(ptr, n), 'pulse:ct1:public:v1:en:home:highlight:text:small:r1');
          assert.equal(mask, 0);
          now += options.dispatchNs ?? BigInt(dispatch) * ms;
          const rc = receive('start', out, 910);
          pending = !rc && view().getInt32(out, true) === 910;
          return rc;
        },
        close_busy(h) { consume(h); return event('drop'); },
        cache_busy_handle_wait(h, out) {
          consume(h);
          assert.notEqual(state, 'waiting');
          const rc = receive('acquire', out, 920);
          acquired = !rc && view().getInt32(out, true) === 920;
          return rc;
        },
        get_state(h, out) {
          transaction(h);
          const rc = event('state');
          owner = !rc && state === 'owner';
          writeU32(out, state === 'owner' ? 8 : 3);
          return rc;
        },
        get_length(h, out) {
          transaction(h);
          assert(!owner);
          view().setBigUint64(out, BigInt(Buffer.byteLength(value)), true);
          return event('length');
        },
        get_body(h, mask, opts, out) {
          transaction(h);
          assert(!owner);
          return event('body') || open(out, false);
        },
        transaction_insert(h, mask, ptr, out) {
          transaction(h);
          assert(owner);
          assert.equal(mask, 64);
          assert.equal(view().getBigUint64(ptr, true), 30000000000n);
          owner = false;
          return event('insert') || open(out, true);
        },
        transaction_cancel(h) {
          transaction(h);
          assert(owner);
          owner = false;
          return event('cancel');
        },
        close(h) {
          transaction(h);
          assert(!owner && body === undefined);
          acquired = false;
          return event('close');
        }
      };
      const select = imports.fastly_async_io.select;
      imports.fastly_async_io.select = (handles, count, ticks, out) => {
        if (!pending && options.fixtures) return select(handles, count, ticks, out);
        assert(pending && !acquired);
        assert.equal(count, 1);
        assert.equal(view().getInt32(handles, true), 910);
        assert.equal(ticks, options.ticks ?? 150);
        if (leader === 'fill') state = 'hit';
        if (leader === 'cancel') state = 'owner';
        now += options.wakeNs ?? BigInt(state === 'waiting' ? ticks : 30) * ms;
        if (options.unwritten !== 'select') writeU32(out, options.index ?? (state === 'waiting' ? -1 : 0));
        return event('select');
      };
      const io = imports.fastly_http_body;
      const { read, write } = io;
      io.read = (h, ptr, n, out) => {
        if (h !== body) return read(h, ptr, n, out);
        assert(!writer);
        return event('read') || read(h, ptr, n, out);
      };
      io.write = (h, ptr, n, end, out) => {
        if (h !== body) return write(h, ptr, n, end, out);
        assert(writer);
        writes++;
        if (event('write') || writes === options.failWriteAt) return 1;
        return write(h, ptr, Math.min(n, options.chunk ?? n), end, out);
      };
      for (const op of ['close', 'abandon']) {
        const finish = io[op];
        io[op] = h => {
          if (h !== body) return finish(h);
          if (op === 'abandon') {
            assert(writer);
            assert.equal(bodyBytes(h).toString(), options.partial ?? '');
          }
          const rc = event(op === 'abandon' ? op : writer ? 'publish' : 'readerClose');
          if (writer && op === 'close' && !rc) published = bodyBytes(h).toString();
          body = undefined;
          assert.equal(finish(h), 0);
          return rc;
        };
      }
    }
  });
  if (options.trap) {
    assert.throws(run, WebAssembly.RuntimeError);
    assert(acquired && owner); // No observed cancel or close on a guest trap.
  } else if (path === '/replay') {
    assert.throws(run, e => e.detail?.lastError === 1007 && e.detail.errorStage === 171);
    assert.deepEqual(trace.filter(t => t.name === 'status_set').map(t => t.status), [500]);
    assert(!pending && !acquired && !owner && body === undefined, events.join(' '));
  } else {
    const result = run();
    options.observe?.(result, clockReads);
    const x = result.instance.exports;
    assert.deepEqual([result.response.status, result.response.body], [status, text]);
    assert(!pending && !acquired && !owner && body === undefined);
    assert.equal(result.outboundRequests.length, options.expectedRequests ?? 0);
    assert.equal(x.pulse_fastly_returning_cleanup_failed(), Number(!!options.cleanup));
    assert.equal(x.pulse_fastly_request_expired(), Number(status === 504));
    if (options.deliveries !== undefined) assert.equal(x.pulse_fastly_jwt_schema_calls(), options.deliveries);
    assert.equal(x.pulse_set_effect_result(0, 1), 0);
    assert.equal(x.pulse_resume(), -2);
  }
  assert.equal(events.join(' '), expected);
  assert.equal(stalled, !!options.stall);
  assert.equal(published, expected.includes('publish') && !options.fail?.includes('publish') ? 'Featured' : undefined);
  assert.equal(trace.filter(t => t.name === 'send_downstream').length, options.trap ? 0 : 1);
  return now;
};
