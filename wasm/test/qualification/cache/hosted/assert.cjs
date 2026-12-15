'use strict';
// No account or network required. Optionally recompute a retained run.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {digest,hash} = require('./build.cjs');
const {classify,pop,parseEvents} = require('./matrix.cjs');
const {schedule,check} = require('./hosted.cjs');
const {summary} = require('./summary.cjs');

assert.equal(pop('cache-x1-DEN'),'DEN');
assert.equal(pop('cache-x1-DEN, cache-y2-SJC'),null);
assert.equal(classify([{pop:'DEN'},{}]),'unverified');
assert.throws(()=>parseEvents(['unrecognized'],'1001'));
const tests=schedule();
assert.equal(new Set(tests.map(t=>t.id)).size,70);
const sample=()=>({served:'cache-x1-DEN',status:200,answer:'match',ms:2});
const denied=check({mode:'deny',n:1,first:[sample()],next:[]});
assert.equal(denied.errors,1);
assert(denied.exposure);
const {key,...cold}=tests.find(t=>t.role==='transaction' && t.phase==='cold-0');
const burst=()=>Array.from({length:12},sample);
const row=check({...cold,first:burst(),next:burst(),boundary:5});
const receipts=Array.from({length:24},(_,i)=>['current','verify'].map(op=>({
  op,client:String(i).padStart(2,'0'),at:i<12?1:6
}))).flat();
receipts.push({op:'value',client:'xx',at:2});
const result=()=>summary({cases:[row]},{[row.id]:receipts}).roles.transaction.cold;
assert.equal(result().healthyWithOneRead,1);
receipts[0].client='01';
assert.equal(result().healthy,0);
row.next[0].pop='SJC';
assert.deepEqual(result().excluded,[row.id]);

// Exercise the driver's byte classifier with synthetic fetches only.
async function diagnostics() {
  const vm=require('node:vm');
  let reply;
  const source=fs.readFileSync(path.join(__dirname,'driver.js'),'utf8')
    .replace(/^import .*;$/gm,'').replace('CONTROL_SHA256',hash('test'));
  const run=vm.runInNewContext(source+'\nrun',{
    crypto,TextEncoder,TextDecoder,Response,addEventListener(){},env:()=>'DEN',
    KVStore:class { async put(){} },CacheOverride:class {},
    fetch:async()=>new Response(reply)
  });
  for(const [shape,value] of [['empty',''],['prefix','edi'],['different','unrelated response']]){
    reply=value;
    const request=new Request('https://example.test',{method:'POST',headers:{'x-control':'test'},
      body:JSON.stringify(coldWithKey())});
    const {first}=await (await run(request)).json();
    assert.equal(first[0].shape,shape);
    assert.equal(first[0].sha256,hash(value));
    assert.equal(first[0].length,Buffer.byteLength(value));
    assert(!JSON.stringify(first).includes(key));
    assert(!JSON.stringify(first).includes('unrelated response'));
  }
  function coldWithKey(){return {...cold,key,n:1,repeat:false};}
}
function replay(directory) {
  const read=name=>JSON.parse(fs.readFileSync(path.join(directory,name+'.json')));
  const report=read('observations');
  assert.equal(report.digest,digest);
  for(const r of report.cases) if(!r.failure) {
    const copy=structuredClone(r);
    for (const s of [...copy.first,...copy.next]) s.served=s.pop?'cache-local-'+s.pop:null;
    const recomputed=check(copy);
    assert.equal(recomputed.errors,r.errors);
    assert.equal(recomputed.exposure,r.exposure);
  }
  const result=summary(report,read('receipts'));
  assert.deepEqual(result,read('summary'));
  console.log('Reproduced',result.completed,'cases, qualification',result.qualification);
}
diagnostics().then(()=>{
  if(process.argv[2]) replay(process.argv[2]);
  console.log('CACHE-04B evidence checks passed');
}).catch(error=>{console.error(error);process.exitCode=1;});
