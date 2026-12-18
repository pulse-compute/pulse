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
const sample=()=>({pop:'DEN',status:200,answer:'match',ms:2});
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
  const control='private-control-token', access='private-access-token', url='https://private.test/trial';
  let reply, served='cache-private-node-DEN', edge='DEN';
  const source=fs.readFileSync(path.join(__dirname,'driver.js'),'utf8')
    .replace(/^import .*;$/gm,'').replace('CONTROL_SHA256',hash(control));
  const run=vm.runInNewContext(source+'\nrun',{
    crypto,TextEncoder,TextDecoder,Response,addEventListener(){},env:()=>edge,
    KVStore:class { async put(){} },CacheOverride:class {},
    fetch:async()=>{
      if (reply instanceof Error) throw reply;
      return new Response(reply,{headers:{'x-served-by':served}});
    }
  });
  async function probe(value) {
    reply=value;
    const request=new Request(url,{method:'POST',headers:{'x-control':control,'x-access':access},
      body:JSON.stringify({...cold,key,n:1,repeat:false})});
    const response=await run(request);
    assert.equal(response.status,200);
    const raw=await response.text();
    for (const canary of [key,control,access,url,'private-node','private-payload','private-error'])
      assert(!raw.includes(canary),'Private canary in driver output');
    const data=JSON.parse(raw);
    assert.equal(data.edge,edge==='DEN'?'DEN':null);
    return data.first[0];
  }
  for(const [shape,value] of [['empty',''],['prefix','edi'],['different','private-payload '+key+access+url]]){
    const sample=await probe(value);
    assert.equal(sample.pop,'DEN');
    assert.equal(sample.shape,shape);
    assert.equal(sample.sha256,hash(value));
    assert.equal(sample.length,Buffer.byteLength(value));
  }
  served='cache-private-node-DEN, cache-x-SJC';
  const match=await probe('edition·'+key+'·✓');
  assert.equal(match.pop,null);
  assert.equal(match.answer,'match');
  served=access;
  edge='private-node';
  assert.equal((await probe('denied')).pop,null);
  assert.equal((await probe(new Error('private-error '+key))).answer,'transport');
}
function replay(directory) {
  const read=name=>JSON.parse(fs.readFileSync(path.join(directory,name+'.json')));
  const report=read('observations');
  assert.equal(report.digest,digest);
  for(const r of report.cases) if(!r.failure) {
    const copy=structuredClone(r);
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
