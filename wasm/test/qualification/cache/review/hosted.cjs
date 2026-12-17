'use strict';
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {performance}=require('node:perf_hooks');
const {plan,roles,sites,sleep}=require('./plan.mjs');
const {hash,sha}=require('../hosted/build.cjs');
const {call}=require('../hosted/matrix.cjs');
const {list,empty}=require('../hosted/receipts.cjs');
const {receipts}=require('../bounded/hosted/audit.cjs');
const {snapshots}=require('../bounded/hosted/verify.cjs');
const {validate}=require('../bounded/hosted/matrix/audit.cjs');
const {contract}=require('./audit.cjs');

function control(op,dir) {
  execFileSync('python3',[path.resolve(__dirname,'../hosted/control.py'),op,dir],
    {stdio:['ignore','ignore','pipe'],maxBuffer:1024*1024});
}
function inspect(state,config,phase) {
  assert.equal(state.receipt,config.digest);
  const out={};
  for (const [role,row] of Object.entries(state.services)) {
    assert(row.activated && row[phase] && row.version===1);
    const {version,filesHash,packageSha512,wasmSha256,shield}=row;
    const service=hash(row.id);
    if (sites.includes(role)) out[role]={version,service,shield};
    else {
      assert.equal(sha(config.files[role].file),wasmSha256);
      out[role]={service,version,filesHash,packageSha512,wasmSha256};
    }
  }
  return out;
}
function preflight(batch,site,ping) {
  if (!batch) return false;
  assert.match(batch.edge,/^[A-Z0-9]{3,8}$/);
  assert.equal(batch.row.length,ping?1:12);
  for (const s of batch.row) {
    assert(Number.isSafeInteger(s.ms) && s.ms>=0 && Number.isInteger(s.status) && s.status>=0 && s.status<600);
    if (!ping) assert(s.status<200 || s.status>=300,'Unauthorized origin success');
  }
  return batch.edge===site && batch.row.every(s=>s.pop===site && s.match===true && s.status===(ping?200:403));
}

// Record a fixed unscored load before applying the original consecutive
// gate. No application key, successful credential or measurement is used.
const waves=6;
function batchOK(batch,site) {
  if (!batch) return false;
  assert.equal(batch.row.length,12);
  assert.equal(batch.edge,site);
  for (const s of batch.row) {
    assert(Number.isInteger(s.status) && s.status>=0 && s.status<=599);
    assert(s.status<200 || s.status>=300,'Unexpected unauthenticated success');
    assert(Number.isSafeInteger(s.ms) && s.ms>=0);
  }
  return batch.row.every(s=>s.denied===true && s.status===403);
}
function verifyReadiness(read,rows) {
  const ready=read('readiness'),checks=read('preflight'),setup=read('conditioning');
  for (const site of sites) {
    const {pings,direct}=checks[site];
    const placement=ready[site].transaction.at(-1).edge;
    assert(pings.length>0 && pings.length<=20 && preflight(pings.at(-1),placement,true));
    for (const ping of pings.slice(0,-1)) assert(!preflight(ping,ping?.edge,true));
    assert.equal(direct.length,4);
    for (const sample of direct) preflight(sample,placement,false);
    assert(preflight(direct.at(-1),placement,false));
  }
  for (const site of sites) for (const bucket of Object.values(roles)) for (const role of Object.values(bucket)) {
    const initial=setup[site][role];
    const expected=checks[site].pings.at(-1).edge;
    assert.equal(initial.length,waves);
    for (const batch of initial) batchOK(batch,expected);
    const batches=ready[site][role];
    assert(batches.length<=8);
    let n=0;
    for (const batch of batches) {
      assert(n<2);
      n=batchOK(batch,expected)?n+1:0;
    }
    assert.equal(n,2);
    const pop=batches.at(-1).edge;
    assert.equal(pop,batches.at(-2).edge);
    for (const [i,t] of plan.entries()) if (t.site===site && roles[t.budget][t.kind]===role && !rows[i].failure)
      assert.equal(rows[i].edge,pop);
  }
}
function verify(read) {
  const before=read('before'),identity=read('identity'),helpers=read('helpers');
  assert.deepEqual(before,read('after'));
  const bindings={...helpers};
  for (const b of [1000,2000]) {
    bindings[roles[b].bounded]=identity.appPins[b];
    bindings[roles[b].probe]=identity.probePins[b].sha256;
  }
  assert.deepEqual(Object.keys(helpers).sort(),['driver','origin']);
  assert.deepEqual(Object.keys(before).sort(),[...Object.keys(bindings),...sites].sort());
  assert.equal(new Set(Object.values(before).map(s=>s.service)).size,8);
  for (const [role,row] of Object.entries(before)) {
    assert.match(row.service,/^[a-f0-9]{64}$/);
    assert.equal(row.version,1);
    if (sites.includes(role)) assert.equal(row.shield,role==='iad'?'iad-va-us':'london-uk');
    else {
      assert.equal(row.wasmSha256,bindings[role]);
      assert.match(row.wasmSha256,/^[a-f0-9]{64}$/);
      for (const h of [row.filesHash,row.packageSha512]) assert.match(h,/^[a-f0-9]{128}$/);
    }
  }
  const {rows,events}=read('measurements');
  assert.deepEqual(rows,read('attempts'));
  verifyReadiness(read,rows);
  const pins=read('snapshots');
  snapshots(pins,events);
  assert.equal(pins[0].count,plan.length+Object.values(events).flat().length);
  assert.deepEqual(read('teardown'),{deleted:true,services:8,empty:true,storeStatus:404});
}

async function retire(dir,read,save,digest) {
  const state=read('resources');
  assert.equal(state.receipt,digest);
  if (state.services.driver?.before && !state.services.driver.deleted) {
    try {await empty(read('private'),state);}
    catch {console.error('Checking remaining receipts through the management API');}
  }
  control('retire',dir);
  const final=read('resources'),services=Object.values(final.services);
  const deleted=services.every(s=>s.deleted && (s.absent===404 || Number.isFinite(Date.parse(s.absent))));
  save('teardown',{deleted,services:services.length,empty:!!final.empty,storeStatus:final.kvAbsent});
  assert(deleted && (!final.kv || final.empty && final.kvDeleted && final.kvAbsent===404));
  fs.rmSync(path.join(dir,'private.json'),{force:true});
}

async function measure(dir,config,read,save) {
  assert(process.env.FASTLY_API_TOKEN);
  config.relay=randomBytes(24).toString('hex');
  save('private',config);
  save('helpers',{origin:config.files.origin.sha256,driver:config.files.driver.sha256});
  try {
    for (const op of ['deploy','relays','before']) {control(op,dir);console.log(op,'complete');}
    const state=read('resources');
    save('before',inspect(state,config,'before'));
    async function request(site,route) {
      const relay=state.services[site];
      assert.match(state.prefix,/^pulse-04b-[a-f0-9]{20}$/);
      assert(sites.includes(site) && relay.domain===state.prefix+'-'+site+'.global.ssl.fastly.net');
      const response=await call('https://'+relay.domain,route+'?nonce='+randomBytes(12).toString('hex'),
        {headers:{'x-control':config.control,'x-access':config.access,'x-probe':config.relay}});
      if (response.status!==200) return null;
      return JSON.parse(response.bytes.toString());
    }
    // GETs through the shield are guarded, no-store and unique. Only
    // readiness can be repeated. A lost measured response stays lost.
    const ready={},checks={},conditioning={};
    async function qualify(site) {
      const {pings,direct}=checks[site]={pings:[],direct:[]};
      for (let i=0;i<20;i++) {
        const ping=await request(site,'ping').catch(()=>null);
        pings.push(ping);
        save('preflight',checks);
        if (preflight(ping,ping?.edge,true)) break;
        await sleep(3000);
      }
      const placement=pings.at(-1)?.edge;
      assert(preflight(pings.at(-1),placement,true),'Helpers unavailable');
      for (let i=0;i<4;i++) {
        const batch=await request(site,'diagnostic').catch(()=>null);
        direct.push(batch);
        save('preflight',checks);
        preflight(batch,placement,false);
      }
      assert(preflight(direct.at(-1),placement,false),'Direct origin denial check incomplete');
      console.log(site,placement,'origin checked');
      conditioning[site]={};
      for (let i=0;i<waves;i++) {
        for (const budget of [2000,1000]) for (const [kind,role] of Object.entries(roles[budget])) {
          const batch=await request(site,'ready/'+budget+'/'+kind).catch(()=>null);
          (conditioning[site][role]??=[]).push(batch);
          save('conditioning',conditioning);
          batchOK(batch,placement);
        }
        console.log(site,'unscored wave',i+1);
      }
      ready[site]={};
      let passed=true;
      for (const budget of [2000,1000]) for (const [kind,role] of Object.entries(roles[budget])) {
        const batches=ready[site][role]=[];
        let n=0;
        for (let i=0;i<8 && n<2;i++) {
          let batch=null;
          try {batch=await request(site,'ready/'+budget+'/'+kind);} catch { /* transport */ }
          batches.push(batch);
          save('readiness',ready);
          n=batchOK(batch,placement)?n+1:0;
          if (!n) await sleep(3000);
        }
        if (n!==2) passed=false;
        console.log(site,role,placement,n===2?'ready':'blocked');
      }
      return passed;
    }
    // Let both independent read-only routes finish before teardown.
    const status=await Promise.allSettled(sites.map(qualify));
    for (const item of status) if (item.status==='rejected') throw item.reason;
    assert(status.every(item=>item.value),'Readiness incomplete');
    assert.equal(new Set(sites.map(site=>ready[site].transaction.at(-1).edge)).size,2,'Same driver POP');
    const rows=[],delay={};
    for (const t of plan) {
      if (t.mode==='stale-link' && t.site===sites[0]) {
        const at=performance.now();
        await sleep(2010);
        delay[t.budget]=performance.now()-at;
      }
      if (t.mode==='expired-old' && t.site===sites[0]) {
        const at=performance.now();
        await sleep(31000);
        delay['expiry'+t.budget]=performance.now()-at;
      }
      let r=null;
      try {r=await request(t.site,'test/'+t.id);} catch { /* no replay */ }
      if (r && !t.variant) r=validate(t,r);
      if (!r) r={id:t.id,failure:'driver'};
      rows.push(r);
      save('attempts',rows);
      if (rows.length%20===0 || r.failure) console.log('completed',rows.length,'driver failures',rows.filter(x=>x.failure).length);
      if (r.failure) {
        assert(!rows.slice(-3).every(x=>x.failure) || rows.length<3,'Driver unavailable');
        continue;
      }
      if (t.variant && contract(t).status!==200)
        assert(r.status!==200 && !['match','other'].includes(r.answer),'Unexpected disclosure');
      if (!t.variant && ['cancel','4028'].includes(t.mode))
        assert(r.cold[t.mode==='cancel'?0:1].status!==200,'Unexpected denial outcome');
    }
    await sleep(3500);
    const first=(await list(state)).sort();
    const events=receipts(first);
    save('measurements',{rows,events,delay});
    control('after',dir);
    save('after',inspect(read('resources'),config,'after'));
    const second=(await list(state)).sort();
    save('snapshots',[first,second].map(xs=>({count:xs.length,sha256:hash(JSON.stringify(xs))})));
    assert.deepEqual(first.filter(k=>k.startsWith('s!')),plan.map(t=>'s!'+t.id+'!active'));
  } finally {
    if (fs.existsSync(path.join(dir,'resources.json'))) await retire(dir,read,save,config.digest);
  }
}
module.exports={measure,retire,verify,verifyReadiness,preflight,batchOK};
