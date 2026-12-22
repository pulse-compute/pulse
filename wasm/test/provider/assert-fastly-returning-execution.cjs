'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const contract = require('../../packages/contracts/src/provider/host-extension');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const { assertExactProviderNative } = require('../../../packages/provider-fastly/src/build/canonical-target');
const { executeFastlyNativePlatformCapabilities: execute } = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');
const createFixture = require('../support/cache-text-fixture.cjs');
const origin = 'https://origin.test';
const key = 'px:a:b:c:d:e:f:g';
const bindingError = {code:'PULSE_HOST_EXTENSION_BINDING'};

function compile({plan, options}) {
  const selected = adapter.select(plan, options);
  const rows = adapter.policy(selected, []).contributions;
  const pin = contract.returning.grant(rows);
  assert.equal(pin, contract.returning.grant([...rows].reverse()));
  for (const returningSha256 of [undefined, 'bad', '0'.repeat(64)])
    assert.throws(() => adapter.source(selected, { returningSha256 }), bindingError);
  const bindings = { returningSha256:pin, backends:{[origin]:'origin'} };
  const native = platform.compileFastlyNativePlatformCapabilitiesPlan(plan, {...options, bindings});
  assertExactProviderNative(native, bindings);
  assert.throws(() => assertExactProviderNative(native, {}), bindingError);
  const manifest = { ...native.manifest };
  delete manifest.hostExtensions;
  assert.throws(() => assertExactProviderNative({...native,manifest}, bindings), {code:'PULSE_HOST_EXTENSION_IMPORT'});
  assert(!JSON.stringify(native.manifest.hostExtensions).includes('_run('));
  return native;
}

// Keep the fake ABI here, outside the provider. Every acquired handle must be
// consumed exactly once. Use the provider's real mock body and HTTP functions.
function run(native, expected, o = {}) {
  const value = Buffer.from(o.hit ?? 'cached');
  const input = o.key ?? key;
  let live = false, body, reader, committed, inserts = 0, cancels = 0, abandons = 0;
  let lookups = 0, reads = 0, writes = 0;
  const result = execute(native, {
    request:{path:o.path || '/page'},
    allowHandledTransportError:!!o.transportFailure,
    fixtures:{
      [origin+'/key']:{body:input},
      [origin+'/value']:{body:o.text ?? 'origin',transportStatus:o.transportFailure ? 1 : 0},
      [origin+'/after']:{body:'!'}
    },
    attachReturningHost({imports, view, writeU32, readUtf8, alloc, bodies, bodyBytes}) {
      const check = h => { assert(live); assert.equal(h, 910); };
      function open(out, reading) {
        assert.equal(body, undefined);
        reader = reading;
        body = alloc('body');
        bodies.set(body,{bytes:reading ? value : Buffer.alloc(0), writes:[], readOffset:0, fixture:{chunkBytes:o.chunk}});
        writeU32(out,body);
        return 0;
      }
      imports.fastly_cache = {
        transaction_lookup(ptr, n, mask, options, out) {
          assert.equal(++lookups, 1);
          assert.equal(readUtf8(ptr,n),'pulse:ct1:'+input);
          assert(n <= 128);
          assert.equal(mask,0);
          live = true;
          writeU32(out,910);
          return 0;
        },
        get_state(h,out) { check(h); writeU32(out,o.state ?? 3); return 0; },
        get_length(h,out) {
          check(h);
          if (o.unknown) return 10;
          view().setBigUint64(out,BigInt(o.length ?? value.length),true);
          return 0;
        },
        get_body(h,mask,options,out) { check(h); assert.equal(mask,0); return open(out,true); },
        transaction_insert(h,mask,ptr,out) {
          check(h);
          assert.equal(++inserts,1);
          assert.equal(mask,64);
          assert.equal(view().getBigUint64(ptr,true),2000000000n);
          assert.equal(view().getBigUint64(ptr+48,true),BigInt(Buffer.byteLength(o.text ?? 'origin')));
          if (o.insertFailure) return 1;
          return open(out,false);
        },
        transaction_cancel(h) { check(h); assert.equal(++cancels,1); return 0; },
        close(h) { check(h); assert.equal(body,undefined); live=false; return 0; }
      };
      const io = imports.fastly_http_body;
      const {read,write} = io;
      io.read = (h,p,n,out) => {
        if (h !== body) return read(h,p,n,out);
        assert(reader && ++reads <= 64);
        assert(n > 0 && n <= 4097);
        if (o.badRead) { writeU32(out,n+1); return 0; }
        return read(h,p,n,out);
      };
      io.write = (h,p,n,end,out) => {
        if (h !== body) return write(h,p,n,end,out);
        assert(!reader && ++writes <= 64);
        if (o.failAt === writes) return 1;
        if (o.badWrite) { writeU32(out,n+1); return 0; }
        return write(h,p,Math.min(n,o.writeChunk ?? n),end,out);
      };
      for (const method of ['abandon','close']) {
        const finish = io[method];
        io[method] = h => {
          if (h !== body) return finish(h);
          if (method === 'abandon') { assert(!reader); abandons++; }
          else if (!reader) committed = bodyBytes(h).toString('utf8');
          body = undefined;
          const status = finish(h);
          assert(!bodies.has(h));
          return status;
        };
      }
    }
  });
  assert.equal(result.response.status,o.transportFailure ? 502 : 200);
  assert.equal(result.response.body,expected);
  assert.equal(result.trace.filter(e=>e.name==='send_downstream').length,1);
  assert.equal(lookups, o.skip ? 0 : 1);
  assert.equal(live,false);
  assert.equal(body,undefined);
  assert.equal(cancels, Number(!!o.cancel));
  assert.equal(abandons, Number(!!o.abandon));
  assert.equal(inserts, Number(!!o.insertFailure || !!o.abandon || o.commit !== undefined));
  assert.equal(committed,o.commit);
  if (o.fetches !== undefined) assert.equal(result.outboundRequests.length,o.fetches);
  if (o.reads !== undefined) assert.equal(reads,o.reads);
  return result;
}

const fixture = createFixture(null,true);
try {
  for (const edit of [d=>d.runtime+=' ', d=>delete d.runtime, d=>d.runtime='@external', d=>d.runtime='a'.repeat(65537)]) {
    const artifact = structuredClone(fixture.artifacts[0]);
    edit(artifact.data);
    assert.throws(()=>contract.normalizeContribution(artifact),{code:'PULSE_HOST_EXTENSION_SOURCE'});
  }
  const native = compile(fixture.compile(`
    const key = await ctx.fetch('https://origin.test/key').text();
    const found = await lookup(ctx,key);
    if (found.status === 'hit') return ctx.text(found.text);
    if (found.status === 'error') return ctx.text(found.code);
    if (found.status === 'bypass') return ctx.text(found.reason);
    if (found.status === 'miss') {
      const text = await ctx.fetch('https://origin.test/value').text();
      const saved = await fill(ctx,key,found.claim,text,2);
      if (saved.status === 'error') return ctx.text(saved.code);
      if (saved.status === 'bypass') return ctx.text(saved.reason);
      const tail = await ctx.fetch('https://origin.test/after').text();
      return ctx.text(saved.status + tail);
    }
    return ctx.text('unexpected');`,true));
  run(native,'ok',{path:'/health', skip:true, fetches:0});
  const hit = run(native,'cached',{fetches:1});
  assert.equal(hit.instance.exports.pulse_set_effect_result(1, 1), 0);
  run(native,'',{hit:'',reads:1});
  const split = '\ufeff😀a\0bπ';
  run(native,split,{hit:split,chunk:1,unknown:true});
  const exact = '😀'.repeat(1024);
  run(native,exact,{hit:exact,reads:2});
  run(native,'too-large',{hit:exact+'x',reads:0});
  run(native,'too-large',{hit:exact+'x',unknown:true,reads:1});
  for (const length of [0,5,7]) run(native,'read',{length});
  run(native,'read',{badRead:true});
  run(native,'read',{hit:'x'.repeat(65),chunk:1,reads:64});
  for (const bytes of [[0xc0,0xaf],[0xed,0xa0,0x80],[0xf0,0x9f]]) run(native,'utf8',{hit:Buffer.from(bytes)});
  for (const bad of ['a',key+':',key+'/',key+'π',key+'x'.repeat(103)]) run(native,'key',{key:bad,skip:true});
  run(native,'cached',{key:key+'x'.repeat(102)});
  run(native,'stale',{state:7,reads:0});
  run(native,'unavailable',{state:0});
  run(native,'filled!',{state:15,commit:'origin',fetches:3,reads:0});
  for (const text of ['',split,exact]) run(native,'filled!',{state:8,text,commit:text,writeChunk:64,fetches:3});
  run(native,'too-large',{state:8,text:exact+'x',cancel:true});
  for (const fault of [{writeChunk:2,failAt:2},{writeChunk:0},{badWrite:true},{writeChunk:1,text:'x'.repeat(65)}])
    run(native,'write',{state:8,abandon:true,...fault});

  const cancel = compile(fixture.compile(`
    const key = 'px:a:b:c:d:e:f:g';
    const found = await lookup(ctx,key);
    if (found.status === 'miss') {
      if (ctx.req.path === '/early') return ctx.text('early');
      const done = await cancel(ctx,key,found.claim);
      return ctx.text(done.status);
    }
    return ctx.text(found.status);`));
  run(cancel,'cancelled',{state:8,cancel:true,fetches:0});
  run(cancel,'early',{path:'/early',state:8,cancel:true});
  run(cancel,'hit');
  require('./assert-fastly-returning-ownership.cjs')(fixture, compile, run);
} finally { fixture.close(); }

const sample = createFixture({ name:'@outside/sensor', definitions: {
  sample: { id:'sensor.v1', operation:'sample', inputs:[{name:'channel',type:'number'}],
    variants:[{status:'ready',fields:[{name:'ok',type:'boolean'}]}],
    imports:[{module:'sensor',name:'measure',parameters:['i64'],results:['f32']},
      {module:'sensor',name:'release',parameters:[],results:['i32']}] }
} });
try {
  fs.mkdirSync(path.join(sample.pkg,'runtime'));
  fs.writeFileSync(path.join(sample.pkg,'runtime/sample.as.ts'),`
function __fixture_sample_run(channel:f64): PulseResult {
  // Check the provider slot directly, independently of the fixture's handle guard.
  const ref = pulseReturningHold("sample")
  if (!ref.length || pulseReturningHold("other").length != 0 ||
      pulseReturningTake("other", ref) || pulseReturningTake("sample", "<>") ||
      !pulseReturningTake("sample", ref) || pulseReturningTake("sample", ref) ||
      pulseReturningHold("sample").length != 0) return new PulseResult("invalid")
  const reading = __fixture_sample(i64(channel))
  const result = new PulseResult("ready")
  if (reading < 0) return result.numeric("ok", reading)
  return result.flag("ok", reading > 0)
}
function __fixture_sample_dispose():void {
  pulseReturningCleanup(__fixture_sample_release())
}`);
  const native = compile(sample.compile(`const result = await sample(ctx,7);
    if (result.ok) return ctx.text(result.status); return ctx.text('off');`,false,'sample'));
  // This immediate extension has no wait or cache dependency. Charge the
  // synchronous disposer to the original 1 s request, including on timeout.
  const measure = (value, delay = 0, failure = 0) => {
    const events = [];
    const result = execute(native,{
      hostcallDelayMs:{'sensor.release':delay},
      attachReturningHost({imports}) {
        imports.sensor = {
          measure(channel) {assert.equal(channel,7n); events.push('measure'); return value;},
          release() {events.push('release'); return failure;}
        };
        const send = imports.fastly_http_resp.send_downstream;
        imports.fastly_http_resp.send_downstream = (...args) => {
          events.push('send');
          return send(...args);
        };
      }
    });
    assert.deepEqual(events,['measure','release','send']);
    assert.equal(result.instance.exports.pulse_fastly_returning_cleanup_failed(),failure);
    return result.response;
  };
  assert.equal(measure(1,999).body,'ready');
  assert.equal(measure(0,0,1).body,'off');
  assert.equal(measure(1,1000).status,504);
  assert.equal(measure(1,1001,1).status,504);
  assert.throws(()=>measure(-1),e=>e.detail?.errorStage===292);
} finally { sample.close(); }
console.log('ok - CACHE-02B authorized external operations, normal resume, bounded body I/O and cleanup');
