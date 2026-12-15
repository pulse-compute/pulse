'use strict';
// Inject at the installed binary boundary. Viceroy HTTP responses alone
// cannot establish whether an individual reader or writer was closed.
const assert = require('node:assert/strict');
const {executeFastlyNativePlatformCapabilities:execute} =
  require('./node_modules/@pulse-compute/provider-fastly/src/testing/native-platform-capabilities-host.js');
const {initial,content,access} = require('./local.cjs');
const {origin} = require('./routes.cjs');

module.exports = function cleanup(id,wasm) {
  const tx = id==='transaction';
  const text = content(initial);
  const traces = {};
  for (const mode of ['miss','hit','revoked','writeFailure']) {
    const calls = [], hit = mode==='hit', denied = mode==='revoked', fail = mode==='writeFailure';
    let live = false, body;
    const winner = {headers:{'x-winner':initial}};
    const result = execute(wasm,{
      request:{path:'/'+id,headers:{'x-access':access}},
      fixtures:{[origin+'/current']:winner,[origin+'/verify']:denied?{status:403}:winner,[origin+'/value']:{body:text}},
      attachReturningHost({imports,writeU32,readUtf8,view,alloc,bodies,bodyBytes}) {
        function check(h) { assert(live && h===910); }
        function open(out) {
          assert.equal(body,undefined);
          body = alloc('body');
          bodies.set(body,{bytes:Buffer.from(hit?text:''),writes:[],readOffset:0,fixture:{}});
          writeU32(out,body);
          return 0;
        }
        function key(ptr,n) { assert(readUtf8(ptr,n)==='pulse:ct1:'+initial); }
        imports.fastly_cache = {
          [tx?'transaction_lookup':'lookup'](ptr,n,mask,opts,out) {
            key(ptr,n); assert(!live); live=true; calls.push('lookup'); writeU32(out,910); return 0;
          },
          get_state(h,out) { check(h); writeU32(out,hit?3:tx?8:0); return 0; },
          get_length(h,out) { check(h); view().setBigUint64(out,BigInt(Buffer.byteLength(text)),true); return 0; },
          get_body(h,mask,opts,out) { check(h); calls.push('reader'); return open(out); },
          transaction_cancel(h) { check(h); calls.push('cancel'); return 0; },
          transaction_insert(h,mask,opts,out) { check(h); calls.push('writer'); return open(out); },
          insert(ptr,n,mask,opts,out) { key(ptr,n); assert(!live); calls.push('writer'); return open(out); },
          close(h) { check(h); assert.equal(body,undefined); live=false; calls.push('close'); return 0; }
        };
        const io = imports.fastly_http_body;
        const write = io.write;
        io.write = (h,...args)=>h===body && fail ? 1 : write(h,...args);
        for (const method of ['abandon','close']) {
          const finish = io[method];
          io[method] = h=>{
            if (h===body) {
              if (!hit && !fail) assert(bodyBytes(h).equals(Buffer.from(text)));
              calls.push((hit?'reader.':'writer.')+method);
              body=undefined;
            }
            return finish(h);
          };
        }
      }
    });
    assert.equal(result.response.status,denied?403:fail?503:200);
    assert.equal(result.trace.filter(t=>t.name==='send_downstream').length,1);
    assert.equal(result.instance.exports.pulse_fastly_returning_cleanup_failed(),0);
    assert(!live && body===undefined);
    const write = 'writer writer.'+(fail?'abandon':'close');
    const expected = hit?'lookup reader reader.close close':denied?
      (tx?'lookup cancel close':'lookup close'):tx?'lookup '+write+' close':'lookup close '+write;
    assert.equal(calls.join(' '),expected);
    traces[mode]=calls;
  }
  return traces;
};
