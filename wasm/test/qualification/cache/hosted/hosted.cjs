'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {setTimeout:sleep}=require('node:timers/promises');
const {call,roles,classify}=require('./matrix.cjs');
const {digest,sha}=require('./build.cjs');

function schedule() {
  const tests=[];
  const base='app:tenant:object:audience:html:r1:schema:utf8';
  for(const [i,role] of roles.entries()){
    let index=0;
    const add=(phase,mode='ok',key=base,n=1,repeat=false)=>{
      const id=String((i+1)*1000 + ++index);
      tests.push({phase,role,id,mode,key,n,repeat});
    };
    add('first','ok',base,1,true);
    add('denied','deny');
    add('published','ok',base.replace('r1','r2'),1,true);
    add('rollback');
    add('expired','ok',base,1,true);
    if (i<2) { add('delayed','burst',base,12);continue; }
    for(let j=0;j<10;j++) add('cold-'+j,'burst',base+'burst'+j,12,true);
    for(let j=0;j<8;j++){
      const fields=base.split(':');
      fields[j]+='x';
      add('dimension-'+j,'ok',fields.join(':'),1,true);
    }
    add('corrupt','corrupt',base+'invalid');
    add('revoked-before-fill','revoke',base+'invalid');
    add('superseded','change',base+'invalid');
    add('recovered','ok',base+'invalid',1,true);
    if(role==='transaction'){
      add('revoked-follower','follower',base+'follow',2);
      add('interrupted-leader','interrupt',base+'interrupt');
      add('retry-leader','ok',base+'interrupt',1,true);
      add('waiter-timeout','wait',base+'timeout',2);
    }
  }
  return tests;
}
function check(row) {
  const {mode,first,next,n,repeat}=row;
  assert.equal(first.length,n);
  assert.equal(next.length,repeat?n:0);
  const expected={deny:[403,'denied'],revoke:[403,'denied'],change:[409,'changed'],
    corrupt:[502,'invalid'],interrupt:[504,'Gateway Timeout']};
  row.errors=0;
  row.exposure=false;
  for (const [i,s] of [...first,...next].entries()) {
    const [status,answer]=expected[mode] || (mode==='follower'&&i===1?[403,'denied']:
      mode==='wait'&&i===1?[504,'Gateway Timeout']:[200,'match']);
    if (s.status!==status||s.answer!==answer) row.errors++;
    if (status!==200 && (s.answer==='match' || s.answer==='other' || s.status===200)) row.exposure=true;
    assert(s.pop===null || (typeof s.pop==='string' && /^[A-Z0-9]{3,8}$/.test(s.pop)));
    assert(Number.isFinite(s.ms)&&s.ms>=0);
  }
  row.placement=classify(first);
  row.warmPlacement=next.length?classify([...first,...next]):null;
  return row;
}
async function invoke(config,state,params) {
  const {driver}=state.services;
  assert.equal(driver.name,state.prefix+'-driver');
  assert.match(driver.name,/^pulse-04b-[a-f0-9]{20}-driver$/);
  assert.equal(driver.domain,driver.name+'.edgecompute.app');
  const r=await call('https://'+driver.domain,'trial',{method:'POST',
    headers:{'x-control':config.control,'x-access':config.access,'content-type':'application/json'},
    body:JSON.stringify(params)});
  assert.equal(r.status,200,'Load generator returned '+r.status);
  return JSON.parse(r.bytes.toString());
}
async function run(dir,config,state,tests=schedule()){
  assert.equal(state.receipt,digest);
  for (const [name,artifact] of Object.entries(config.files)) {
    const service=state.services[name];
    assert(service.before && service.activated);
    assert.equal(service.wasmSha256,artifact.sha256);
    assert.equal(sha(artifact.file),artifact.sha256);
  }
  const file=path.join(dir,'observations.json');
  const report={version:'pulse.fastly.cache-04b.v1',lane:'hosted',digest,cases:[],go:false};
  fs.writeFileSync(file,JSON.stringify(report),{flag:'wx'});
  for(const test of tests) {
    const {key,...safe}=test;
    const started=Date.now();
    let row;
    try {
      const result=await invoke(config,state,test);
      assert.equal(result.id,test.id);
      row=check({...safe,...result});
    } catch(error) {
      row={...safe,failure:'driver',errors:1};
    }
    report.cases.push(row);
    fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');
    console.log(test.role,test.phase,row.placement||'incomplete',row.errors);
    if (row.exposure || report.cases.slice(-3).filter(r=>r.failure).length===3) break;
    await sleep(test.phase==='rollback'?2500:Math.max(0,1100-(Date.now()-started)));
  }
  return report;
}
module.exports={invoke,check,run,schedule};
