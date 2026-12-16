'use strict';
const assert = require('node:assert/strict');
const { executeFastlyNativePlatformCapabilities: execute } = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');

// A pending waiter and an acquired transaction deliberately have different
// identities. The simulated leader changes state only inside select.
module.exports = function check(native, options, status, text, expected) {
  const { path = '/page', leader, prior = 0, dispatch = 0, value = 'Featured' } = options;
  const events = [];
  let pending = false, acquired = false, body, owner = false, writer = false, published;
  let state = leader ? 'waiting' : 'owner', now = 0;
  const result = execute(native, {
    request: { path, headers: { 'x-case': 'r1' } },
    monotonicClock: () => ({ nanoseconds: BigInt(now) * 1000000n }),
    afterHostcall({ module, name }) {
      if (module === 'fastly_http_req' && name === 'uri_get') now += prior;
    },
    attachReturningHost({ imports, view, writeU32, readUtf8, alloc, bodies, bodyBytes }) {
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
      imports.fastly_cache = {
        transaction_lookup_async(ptr, n, mask, opts, out) {
          assert.equal(readUtf8(ptr, n), 'pulse:ct1:public:v1:en:home:highlight:text:small:r1');
          assert.equal(mask, 0);
          events.push('start');
          pending = true;
          now += dispatch;
          writeU32(out, 910);
          return 0;
        },
        close_busy(h) { consume(h); events.push('drop'); return 0; },
        cache_busy_handle_wait(h, out) {
          consume(h);
          assert.notEqual(state, 'waiting');
          events.push('acquire');
          acquired = true;
          writeU32(out, 920);
          return 0;
        },
        get_state(h, out) {
          transaction(h);
          owner = state === 'owner';
          events.push(state);
          writeU32(out, owner ? 8 : 3);
          return 0;
        },
        get_length(h, out) {
          transaction(h);
          assert(!owner);
          view().setBigUint64(out, BigInt(Buffer.byteLength(value)), true);
          return 0;
        },
        get_body(h, mask, opts, out) { transaction(h); assert(!owner); return open(out, false); },
        transaction_insert(h, mask, ptr, out) {
          transaction(h);
          assert(owner);
          assert.equal(mask, 64);
          assert.equal(view().getBigUint64(ptr, true), 30000000000n);
          owner = false;
          events.push('insert');
          return open(out, true);
        },
        transaction_cancel(h) {
          transaction(h);
          assert(owner);
          owner = false;
          events.push('cancel');
          return 0;
        },
        close(h) {
          transaction(h);
          assert(!owner && body === undefined);
          events.push('close');
          acquired = false;
          return 0;
        }
      };
      imports.fastly_async_io.select = (handles, count, ticks, out) => {
        assert(pending && !acquired);
        assert.equal(count, 1);
        assert.equal(view().getInt32(handles, true), 910);
        assert.equal(ticks, 150);
        events.push('select');
        if (leader === 'fill') state = 'hit';
        if (leader === 'cancel') state = 'owner';
        now += state === 'waiting' ? ticks : 30;
        writeU32(out, state === 'waiting' ? -1 : 0);
        return 0;
      };
      const close = imports.fastly_http_body.close;
      imports.fastly_http_body.close = h => {
        if (body === h) {
          if (writer) published = bodyBytes(h).toString();
          events.push(writer ? 'publish' : 'read');
          body = undefined;
        }
        return close(h);
      };
    }
  });
  assert.deepEqual([result.response.status, result.response.body], [status, text]);
  assert.equal(events.join(' '), expected);
  assert.equal(published, expected.includes('publish') ? 'Featured' : undefined);
  assert(!pending && !acquired && !owner && body === undefined);
  assert.equal(result.outboundRequests.length, 0);
  assert.equal(result.trace.filter(t => t.name === 'send_downstream').length, 1);
  assert.equal(result.instance.exports.pulse_fastly_returning_cleanup_failed(), 0);
};
