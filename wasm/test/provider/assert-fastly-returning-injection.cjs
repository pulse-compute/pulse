'use strict';

const assert = require('node:assert/strict');
const {executeFastlyNativePlatformCapabilities:execute} = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');

const value = 'https://origin.test/value';
const lookup = 'lookup state';
const cancelled = lookup + ' cancel close';
const inserted = lookup + ' insert';
const written = inserted + ' write writer.close close';
const abandoned = inserted + ' write abandon close';
const opened = lookup + ' length body';
const read = opened + ' read reader.close close';
const hit = opened + ' read read reader.close close';
const overflow = 'x'.repeat(4097);

// The 16 spike controls, now compiled through returning.v1. A failed insert
// has unknown ownership, so it closes without the prototype's second mutation.
const controls = [
  ['success', written],
  ['deny', '', {status:403, expected:'denied'}],
  ['early', cancelled, {text:'',status:502,expected:'empty'}],
  ['oversize', cancelled, {text:overflow}],
  ['lookup', 'lookup', {fail:['lookup']}],
  ['state', lookup+' close', {fail:['state']}],
  ['insert', inserted+' close', {fail:['insert']}],
  ['body', opened+' close', {cached:'cached',fail:['body']}],
  ['read', read, {cached:'cached',fail:['read']}],
  ['stale', lookup+' close', {state:7}],
  ['hit', hit, {cached:'cached',expected:'cached'}],
  ['empty-hit', read, {cached:'',expected:''}],
  ['too-big-hit', lookup+' length close', {cached:overflow}],
  ['write', abandoned, {fail:['write']}],
  ['close', written, {fail:['close'],cleanup:true}],
  ['transport', cancelled, {sendStatus:1,status:502,expected:'Bad Gateway'}]
];
const detail = (expected, fail, extra={}) => ({path:'/detail',expected,fail,...extra});
const timeout = {status:504,expected:'Gateway Timeout'};
const faults = [
  ['cancel', cancelled, detail('cancel:unknown',['cancel'],{path:'/cancel',cleanup:true})],
  ['cancel-at-close', cancelled, {text:'',status:502,expected:'empty',fail:['cancel','close'],cleanup:true}],
  ['invalid-before-dispatch', cancelled, detail('ttl:not-written',[],{path:'/invalid'})],
  ['invalid-and-cancel', cancelled, detail('ttl:not-written',['cancel'],{path:'/invalid',cleanup:true})],
  ['wrong-claim', cancelled, detail('claim:not-written',[],{path:'/wrong'})],
  ['state-and-close', lookup+' close', detail('state:unknown',['state','close'],{cleanup:true})],
  ['reader-close', hit, detail('close:not-written',['reader.close'],{cached:'cached',cleanup:true})],
  ['read-and-close', read, detail('read:not-written',['read','reader.close','close'],{cached:'cached',cleanup:true})],
  ['bad-read-count', read, detail('read:not-written',[],{cached:'cached',badRead:true})],
  ['short-read', hit, detail('read:not-written',[],{cached:'cached',length:7})],
  ['insert-uncertain', inserted+' close', detail('insert:unknown',['insert','close'],{cleanup:true})],
  ['partial-write', inserted+' write write write writer.close close', {chunk:2}],
  ['stalled-write', abandoned, detail('write:unknown',[],{chunk:0})],
  ['bad-write-count', abandoned, detail('write:unknown',[],{badWrite:true})],
  ['partial-then-error', inserted+' write write abandon close',detail('write:unknown',[],{chunk:2,failSecond:true})],
  ['abandon', abandoned, detail('write:unknown',['write','abandon','close'],{cleanup:true})],
  ['writer-close', written, detail('write:unknown',['writer.close'],{cleanup:true})],
  ['committed-close', written, detail('close:committed',['close'],{cleanup:true})],
  ['late-lookup', 'lookup close', {...timeout,delay:'lookup'}],
  ['late-state', cancelled, {...timeout,delay:'state'}],
  ['late-read', read, {...timeout,cached:'cached',delay:'read'}],
  ['late-origin', cancelled, {...timeout,slowOrigin:true}],
  ['transport-cleanup-error', cancelled, {sendStatus:1,status:502,expected:'Bad Gateway',fail:['cancel'],cleanup:true}],
  ['transport-expiry-during-dispose', cancelled, {...timeout,sendStatus:1,delay:'cancel'}],
  ['late-insert', inserted+' abandon close', {...timeout,delay:'insert'}],
  ['late-write', abandoned, {...timeout,delay:'write'}],
  ['late-writer-close', written, {...timeout,delay:'writer.close'}],
  ['duplicate', written, {path:'/duplicate',duplicate:true}],
  ['trap', lookup, {text:'test-trap',trap:true}],
  ['terminate', inserted, {terminate:true}],
  ['interrupt-early-send', cancelled, {text:'',interruptSend:true}],
  ['interrupt-timeout-send', cancelled, {slowOrigin:true,interruptSend:true}],
  ['interrupt-failed-cleanup-send', cancelled, {text:'',fail:['cancel'],interruptSend:true}],
  ['interrupt-committed-send', written, {interruptSend:true}],
  ['fresh-after-termination', written]
];

function inject({native,plan,options}, name, expectedCalls, o={}) {
  const calls = [], controller = new AbortController();
  const text = o.text ?? 'origin', bytes = Buffer.from(o.cached ?? '');
  const stopped = new Error('request terminated');
  let trace, body, writer, live = false, writeCount = 0, fetches = 0, observed = 0;
  const status = call => {
    calls.push(call);
    return o.fail?.includes(call) ? 1 : 0;
  };
  const run = () => execute(native,{
    request:{path:o.path || '/page'},signal:controller.signal,allowHandledTransportError:true,
    fixtures:{
      'https://origin.test/current':{body:name==='deny'?'none':'r1'},
      [value]:{body:text,sendStatus:o.sendStatus,delayMs:o.slowOrigin ? options.maxDurationMs+1 : 0}
    },
    onOutboundRequest(r) { if (r.url === value) fetches++; },
    afterHostcall({advance}) {
      if (observed === calls.length) return;
      observed = calls.length;
      if (o.delay && calls.at(-1) === o.delay) advance(options.maxDurationMs+50);
      if (o.terminate && calls.at(-1) === 'insert') controller.abort(stopped);
    },
    attachReturningHost(host) {
      const {imports,alloc,bodies,bodyBytes,writeU32,view} = host;
      trace = host.trace;
      // Simulate an exit at the host boundary, before the invocation epilogue.
      if (o.interruptSend) imports.fastly_http_resp.send_downstream = () => {
        assert.equal(calls.join(' '),expectedCalls);
        assert(!live);
        assert.equal(body,undefined);
        throw stopped;
      };
      const check = h => { assert(live); assert.equal(h,910); };
      const open = (out,writing) => {
        assert.equal(body,undefined);
        writer = writing;
        body = alloc('body');
        bodies.set(body,{bytes:writing?Buffer.alloc(0):bytes,writes:[],readOffset:0});
        writeU32(out,body);
        return 0;
      };
      imports.fastly_cache = {
        transaction_lookup(p,n,mask,config,out) {
          assert(!live);
          writeU32(out,910); // Poisoned out-parameter must be ignored on failure.
          const rc = status('lookup');
          live = rc === 0;
          return rc;
        },
        get_state(h,out) {
          check(h);
          writeU32(out,o.state ?? (o.cached === undefined ? 8 : 3));
          return status('state');
        },
        get_length(h,out) {
          check(h);
          view().setBigUint64(out,BigInt(o.length ?? bytes.length),true);
          return status('length');
        },
        get_body(h,mask,config,out) { check(h); return status('body') || open(out,false); },
        transaction_insert(h,mask,config,out) { check(h); return status('insert') || open(out,true); },
        transaction_cancel(h) { check(h); return status('cancel'); },
        close(h) { check(h); assert.equal(body,undefined); live=false; return status('close'); }
      };
      const io = imports.fastly_http_body;
      const {read,write} = io;
      io.read = (h,p,n,out) => {
        if (h !== body) return read(h,p,n,out);
        assert(!writer);
        if (status('read')) return 1;
        if (o.badRead) { writeU32(out,n+1); return 0; }
        return read(h,p,n,out);
      };
      io.write = (h,p,n,end,out) => {
        if (h !== body) return write(h,p,n,end,out);
        assert(writer);
        if (status('write') || (++writeCount===2 && o.failSecond)) return 1;
        if (o.badWrite) { writeU32(out,n+1); return 0; }
        return write(h,p,Math.min(n,o.chunk ?? n),end,out);
      };
      for (const op of ['close','abandon']) {
        const finish = io[op];
        io[op] = h => {
          if (h !== body) return finish(h);
          if (writer && op==='close') assert.deepEqual(bodyBytes(h),Buffer.from(text));
          const rc = status(op==='abandon' ? op : writer ? 'writer.close' : 'reader.close');
          body = undefined;
          assert.equal(finish(h),0);
          return rc;
        };
      }
    }
  });
  const sends = () => trace.filter(t=>t.name==='send_downstream').length;
  if (o.interruptSend) {
    assert.throws(run,e=>e===stopped);
  } else if (o.trap || o.terminate) {
    assert.throws(run,o.trap ? WebAssembly.RuntimeError : e=>e===stopped);
    assert.equal(sends(),0);
    assert(live); // Instance termination skipped normal dispose. No fabricated cleanup.
    assert.equal(body !== undefined,!!o.terminate);
  } else {
    const result = run();
    assert.equal(result.response.status,o.status ?? 200);
    assert.equal(result.response.body,o.expected ?? text);
    assert.equal(sends(),1);
    assert(!live);
    assert.equal(body,undefined);
    assert.equal(result.instance.exports.pulse_fastly_returning_cleanup_failed(),Number(!!o.cleanup));
    assert.equal(result.instance.exports.pulse_fastly_request_expired(),Number(o.status===504));
    if (o.duplicate) {
      assert.equal(result.instance.exports.pulse_fastly_jwt_schema_calls(),1);
      assert.equal(fetches,1);
    }
    if (name==='success') {
      const site = plan.effects.findIndex(e=>e.operation==='fill');
      assert(site >= 0);
      assert.equal(result.instance.exports.pulse_set_effect_result(site,1),0);
      assert.equal(sends(),1);
    }
  }
  assert.equal(calls.join(' '),expectedCalls);
  assert(fetches <= 1);
  if (['late-lookup','late-state','late-read','hit','empty-hit','deny'].includes(name)) assert.equal(fetches,0);
}

module.exports = function check(built) {
  for (const row of [...controls,...faults]) {
    try { inject(built,...row); }
    catch (error) { console.error('failed returning case',row[0]); throw error; }
  }
  console.log('ok - CACHE-03B',controls.length,'spike cases and',faults.length,'additional fault and recovery cases');
};
