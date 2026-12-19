'use strict';
const assert=require('node:assert/strict');
const {invoke}=require('./hosted.cjs');
const {parseEvents}=require('./matrix.cjs');

async function list(state) {
  assert(/^[A-Za-z0-9]+$/.test(state.kv));
  const keys=[];
  let cursor;
  do {
    const params=new URLSearchParams({consistency:'strong',limit:1000});
    if(cursor) params.set('cursor',cursor);
    const response=await fetch('https://api.fastly.com/resources/stores/kv/'+state.kv+'/keys?'+params,
      {headers:{'Fastly-Key':process.env.FASTLY_API_TOKEN,accept:'application/json'},
        redirect:'error',signal:AbortSignal.timeout(45000)});
    assert.equal(response.status,200);
    const data=await response.json();
    keys.push(...data.data);
    cursor=data.meta?.next_cursor;
    assert(keys.length<=5000 && (!cursor || data.data.length));
  } while(cursor);
  assert.equal(new Set(keys).size,keys.length);
  assert(keys.every(k=>/^[sr]!\d{4}!/.test(k)));
  return keys;
}
function events(keys) {
  const groups={};
  for(const k of keys.filter(k=>k.startsWith('r!'))) (groups[k.slice(2,6)]??=[]).push(k);
  return Object.fromEntries(Object.entries(groups).map(([id,rows])=>[id,parseEvents(rows,id)]));
}

async function empty(config,state) {
  // The driver has access only to the run-specific store. An ambiguous
  // deletion is reconciled by listing again, never by assuming success.
  for(const size of [24,12,4]){
    const pending=await list(state);
    if(!pending.length) return;
    const batches=[];
    while(pending.length) batches.push(pending.splice(0,size));
    async function worker(){
      while(batches.length) {
        const remove=batches.shift();
        try { assert.equal(await invoke(config,state,{remove}),remove.length); }
        catch { return; }
      }
    }
    await Promise.all(Array.from({length:6},worker));
  }
  assert.equal((await list(state)).length,0);
}
module.exports={events,list,empty};
