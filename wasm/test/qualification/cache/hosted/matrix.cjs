'use strict';
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {hash} = require('./build.cjs');

const roles = ['live','prepared','simple','transaction'];
const initial = 'app:tenant:object:audience:html:r1:schema:utf8';
const body = key=>'edition·'+key+'·✓';
const percentile = (xs,q)=>xs.toSorted((a,b)=>a-b)[Math.ceil(q*xs.length)-1];
const timing = xs=>({n:xs.length,p50Ms:percentile(xs,.5),p95Ms:percentile(xs,.95)});
function pop(header) {
  const names = (header||'').split(',');
  return names.length===1 && /^cache-[a-z0-9-]+-[A-Z0-9]{3,8}$/.test(names[0].trim())
    ? names[0].trim().split('-').at(-1) : null;
}
async function call(base,route,options={}) {
  const start = performance.now();
  const response = await fetch(base+'/'+route,{...options,redirect:'error',signal:AbortSignal.timeout(30000)});
  const bytes = Buffer.from(await response.arrayBuffer());
  return {status:response.status,bytes,ms:Math.round((performance.now()-start)*100)/100,
    pop:pop(response.headers.get('x-served-by'))};
}

function controller(url,control) {
  return async (op,value='')=>{
    const result = await call(url,op,{method:'POST',headers:{'x-control':control},body:value});
    assert.equal(result.status,200,'Origin '+op+' HTTP '+result.status);
    return result.bytes.toString();
  };
}
async function drain(admin) {
  let deleted=0;
  for (let i=0;i<160;i++) {
    const n = await admin('drain');
    assert(/^([0-9]|1[0-9]|2[0-4])$/.test(n));
    if (n==='0') return deleted;
    deleted+=Number(n);
  }
  throw Error('Drain did not converge');
}
function parseEvents(rows,id) {
  assert(Array.isArray(rows) && rows.length<100 && new Set(rows).size===rows.length);
  return rows.map(raw=>{
    assert(/^r!\d{4}!(current|verify|value|[abcd])!(xx|\d\d)![A-Za-z0-9_-]{1,16}!\d{13}![a-f0-9-]{36}$/.test(raw));
    const [,epoch,op,client,site,time] = raw.split('!');
    assert.equal(epoch,id);
    return {op,client,site,at:Number(time),event:hash(raw).slice(0,16)};
  }).sort((a,b)=>a.at-b.at);
}
function classify(samples) {
  const pops = new Set(samples.map(s=>s.pop));
  return !samples.length || samples.some(s=>!s.pop)?'unverified':pops.size===1?'single':'mixed';
}
function assess(row,expected,reads,checks,local) {
  const {samples,events} = row;
  const issues = [];
  const expect = (ok,label)=>{if (!ok) issues.push(label);};
  const clients = op=>events.filter(e=>e.op===op).map(e=>Number(e.client)).sort((a,b)=>a-b);
  const all = samples.map((_,i)=>i);
  const current = clients('current'), verify = clients('verify');
  const content = events.filter(e=>!['current','verify'].includes(e.op));
  row.counts = {current:current.length,verify:verify.length,content:content.length};
  row.errors = samples.filter((s,i)=>s.status!==expected[i] || !s.bytesMatch).length;
  row.placement = local?'local':classify(samples);
  row.timing = timing(samples.map(s=>s.ms));
  expect(!row.errors,'response');
  expect(JSON.stringify(current)===JSON.stringify(all),'policy');
  expect(JSON.stringify(verify)===JSON.stringify(checks),'recheck');
  expect(content.every(e=>row.role==='live'?/^[abcd]$/.test(e.op):e.op==='value'),'origin-route');
  if (row.role==='live' && reads) for (const op of 'abcd')
    expect(content.filter(e=>e.op===op).length===samples.length,'fragment-'+op);
  const comparable = local || row.placement==='single';
  if (reads==='rollback') expect(content.length<=1,'rollback');
  else if (reads==='simple') expect(content.length>=1 && content.length<=samples.length,'simple-reads');
  else if (comparable || reads===0 || row.role!=='transaction') expect(content.length===reads,'content-count');
  if (['wait','follower'].includes(row.mode)) {
    const first = who=>events.find(e=>e.op==='current' && e.client===who)?.at;
    const leader = content[0]?.at;
    const order = row.mode==='wait' ? first('01')<first('00') && first('00')<=leader && leader<first('01')+550 :
      first('00')<=leader && leader<first('01') && first('01')<leader+450;
    expect(order,'overlap-unconfirmed');
  }
  row.issues=issues;
  return row;
}

async function matrix({admin,access,url,role,local,report,save}) {
  const cached = ['simple','transaction'].includes(role);
  let key=initial;
  async function sample(phase,reads,{mode='ok',n=1,status=200,expected=Array(n).fill(status),checks}={}) {
    const id=String(9999-report.cases.length);
    const row={role,id,phase,mode,samples:[],events:[]};
    report.cases.push(row);
    save();
    await admin('phase',['s',id,mode,key].join('!'));
    async function request(i) {
      const credential=access+'.'+id+'.'+String(i).padStart(2,'0');
      const r = await call(url,role,{headers:{'x-access':credential,'cache-control':'no-cache'}});
      const want = expected[i]===200 ? body(key) :
        ({403:'denied',409:'changed',502:'invalid',504:'Gateway Timeout'})[expected[i]];
      const bytesMatch = r.bytes.equals(Buffer.from(want));
      if (!bytesMatch) report.unsafe=true;
      return {status:r.status,pop:local?null:r.pop,ms:r.ms,bytesMatch};
    }
    let results;
    if (mode==='follower'||mode==='wait') {
      const first=mode==='wait'?1:0;
      const deferred=async()=>{await sleep(mode==='wait'?455:125);return request(1-first);};
      results = await Promise.allSettled([request(first),deferred()]);
      if (first===1) results.reverse();
    } else results=await Promise.allSettled(expected.map((_,i)=>request(i)));
    row.samples = results.map(r=>r.status==='fulfilled'?r.value:{status:0,pop:null,ms:0,bytesMatch:false});
    row.events = parseEvents(JSON.parse(await admin('receipts',id)),id);
    const wanted=checks || expected.flatMap((s,i)=>[200,409].includes(s)?[i]:[]);
    assess(row,expected,reads,wanted,local);
    save();
    if (row.errors || report.unsafe) throw Error('Response mismatch on '+role+'/'+phase);
  }
  const reads=role==='live'?4:1;
  await sample('first',reads);
  await sample('repeat',cached?0:reads*12,{n:12});
  await sample('denied',0,{mode:'deny',status:403});
  await sample('restored',cached?0:reads);
  key=initial.replace(':r1:',':r2:');
  await sample('published',reads);
  await sample('after-publish',cached?0:reads);
  key=initial;
  await sample('rollback',cached?'rollback':reads);
  if (!cached) return sample('delayed',reads*12,{n:12,mode:'burst'});
  for(let i=0;i<8;i++) {
    const fields=initial.split(':');
    fields[i]+='x';
    key=fields.join(':');
    await sample('dimension-'+i,1);
    await sample('reuse-'+i,0);
  }
  key=initial+'reject';
  await sample('corrupt',1,{mode:'corrupt',status:502});
  await sample('revoked-before-fill',1,{mode:'revoke',status:403,checks:[0]});
  await sample('superseded-before-fill',1,{mode:'change',status:409});
  await sample('recovered',1);
  await sample('revoked-hit',0,{mode:'revoke',status:403,checks:[0]});
  await sample('superseded-hit',0,{mode:'change',status:409});
  key=initial+'ttl';
  await sample('seed-expiry',1);
  await sample('before-expiry',0);
  await sleep(2200);
  await sample('expired',1);
  await sample('after-expiry',0);
  for(let i=0;i<10;i++){
    key=initial+'burst'+i;
    await sample('cold-'+i,role==='transaction'?1:'simple',{mode:'burst',n:12});
    await sample('warm-'+i,0,{n:12});
  }
  if(role==='transaction') {
    key=initial+'deny';
    await sample('revoked-follower',1,{mode:'follower',expected:[200,403],checks:[0,1]});
    key=initial+'stop';
    await sample('interrupted-leader',1,{mode:'interrupt',status:504});
    await sample('retry-leader',1);
    await sample('warm-after-interruption',0);
    key=initial+'blocked';
    await sample('waiter-timeout',1,{mode:'wait',expected:[200,504]});
    await sample('warm-after-wait',0);
  }
}
module.exports = {roles,controller,drain,matrix,assess,call,pop,parseEvents,classify};
