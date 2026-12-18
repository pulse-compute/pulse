'use strict';
// Inject readiness offsets into the pinned bounded consumer. This exercises
// follower decisions only. No hosted clocks, owners or KV calls are simulated.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {executeFastlyNativePlatformCapabilities:execute}=
  require('../../../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');
const {wait,origin,access,keyFor,content}=require('../bounded/cases.cjs');
const {measure}=require('../bounded/matrix.cjs');
const {inspect}=require('./build.cjs');
const {timing,describe}=require('./timing.cjs');

function follower(wasm,budget,readyMs,expected,verifyMs=0) {
  const key=keyFor(1), text=content(key);
  const policy=expected.endsWith('omitted')?'optional':'required';
  const headers={'x-winner':key,'x-wait-policy':policy,'x-cache-mode':'enabled'};
  const requests=[],calls=[];
  let elapsed=0;
  const r=execute(wasm,{
    monotonicClock:ms=>({nanoseconds:BigInt(ms+elapsed)*1000000n}),
    request:{path:'/page',headers:{'x-access':access}},
    fixtures:{[origin+'/current']:{headers},[origin+'/verify']:{headers,delayMs:verifyMs}},
    onOutboundRequest({url}) { requests.push(url); },
    attachReturningHost({imports,view,writeU32,readUtf8,alloc,bodies}) {
      const select=imports.fastly_async_io.select;
      imports.fastly_async_io.select=(ptr,n,ticks,out)=>{
        if (view().getInt32(ptr,true)!==911) return select(ptr,n,ticks,out);
        assert.equal(n,1);
        assert.equal(ticks,wait.capMs);
        calls.push('select');
        elapsed=Math.min(readyMs,ticks);
        writeU32(out,readyMs>=ticks?-1:0);
        return 0;
      };
      imports.fastly_cache={
        transaction_cancel() { assert.fail('Follower cancelled an owner'); },
        transaction_insert() { assert.fail('Follower attempted a fill'); },
        transaction_lookup_async(ptr,n,mask,opts,out) {
          assert.equal(readUtf8(ptr,n),'pulse:ct1:'+key);
          calls.push('lookup'); writeU32(out,911); return 0;
        },
        close_busy(h) { assert.equal(h,911); calls.push('drop'); return 0; },
        cache_busy_handle_wait(h,out) {
          assert.equal(h,911); calls.push('acquire'); writeU32(out,910); return 0;
        },
        get_state(h,out) { assert.equal(h,910); writeU32(out,3); return 0; },
        get_length(h,out) { view().setBigUint64(out,BigInt(Buffer.byteLength(text)),true); return 0; },
        get_body(h,mask,opts,out) {
          const id=alloc('body');
          bodies.set(id,{bytes:Buffer.from(text),writes:[],readOffset:0,fixture:{}});
          writeU32(out,id);
          return 0;
        },
        close(h) { assert.equal(h,910); calls.push('close'); return 0; }
      };
    }
  });
  const dropped=expected.startsWith('timeout');
  assert.deepEqual(calls,dropped?['lookup','select','drop']:['lookup','select','acquire','close']);
  assert.deepEqual(requests,dropped?[origin+'/current']:[origin+'/current',origin+'/verify']);
  assert.equal(r.instance.exports.pulse_fastly_returning_cleanup_failed(),0);
  assert.equal(r.trace.filter(x=>x.name==='send_downstream').length,1);
  return measure(r.response,key,expected,r.monotonicMs+elapsed,budget);
}

// Unordered receipts, late arrivals and failed refills must remain distinct.
const burst={mode:'slow',cold:[{label:'filled'},...[1,2,3].map(index=>({index,offset:1}))],warm:[]};
const events=[['verify','00',1716],['current','01',1100],['current','02',1693],
  ['current','03',1794],['value','xx',1000]].map(([op,client,at])=>({op,client,at}));
const sample=describe(burst,events);
assert.equal(sample.dispatchSpreadMs,0);
assert.equal(sample.originMs.arrivalSpread,694);
assert.deepEqual(sample.readers.map(r=>[r.gap,r.predicted]),[[616,'timeout'],[23,'hit'],[-78,'hit']]);
const refill=describe(burst,[{op:'value',client:'xx',at:1800},...events]);
assert.equal(refill.originMs.valueToVerify,716);
assert(refill.readers.every(r=>r.predicted===null));
assert(describe(burst,events.slice(1)).readers.every(r=>r.gap===null));

const [bundle,digest,dir]=process.argv.slice(2);
assert(bundle && digest && dir,'Supply the candidate directory, receipt digest and completed run');
inspect(bundle,digest);
const read=name=>JSON.parse(fs.readFileSync(path.join(dir,name+'.json')));
const input=read('measurements'),report=read('report');
const result=timing(input,report);
assert.equal(result.bursts.length,48);
assert.throws(()=>timing(input,{...report,responses:0}),/disagrees/);
assert.throws(()=>timing({...input,rows:input.rows.slice(1)},report),/Incomplete/);
for (const events of Object.values(input.events)) events.reverse();
assert.deepEqual(timing(input,report),result);
for (const budget of [1000,2000]) {
  const wasm=fs.readFileSync(path.join(bundle,'bounded-'+budget+'.wasm'));
  // Same 700 ms publication. Change only when the follower looks up.
  for (const start of [0,549,551,693,705]) {
    const ready=Math.max(0,700-start);
    const expected=start<=549?'timeout-unavailable':'hit';
    const sample=follower(wasm,budget,ready,expected);
    assert.equal(sample.ms,Math.min(ready,wait.capMs));
  }
  // Same 40 ms content. Change only the delay before publication.
  follower(wasm,budget,40+11,'hit');
  follower(wasm,budget,40+469,'timeout-omitted');
  follower(wasm,budget,40+469,'timeout-unavailable');
  // A ready hit is still subject to the final authorization deadline.
  follower(wasm,budget,0,'expired',budget+1);
}
console.log('ok - replay controls and 18 injected follower cases. Original verdict:',report.status);
