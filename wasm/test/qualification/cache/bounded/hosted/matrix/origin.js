import { KVStore } from 'fastly:kv-store';
import { CoreCache } from 'fastly:cache';
import { env } from 'fastly:env';
import { origin } from './matrix/experiment.mjs';
import { sleep } from './protocol.mjs';

async function accept(value) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('')==='ACCESS_SHA256';
}
function write(k,value) {
  const body=CoreCache.insert(k,{maxAge:15000,userMetadata:value});
  body.append('1');
  body.close();
}
function read(k) {
  const entry=CoreCache.lookup(k);
  if (!entry) return null;
  try {return entry.state().usable()?new TextDecoder().decode(entry.userMetadata()):null;}
  finally {entry.close();}
}
const markers={has:k=>read(k)==='1',set:k=>write(k,'1')};

addEventListener('fetch',event=>{
  const receipts=new KVStore('receipts'), pending=[];
  // Capture the event at observation time. Do not even start durable writes
  // until the response is sent. A lost write still invalidates the trial.
  const store={list:o=>receipts.list(o),put:k=>pending.push(k)};
  const result=origin(event.request,store,env('FASTLY_POP')||'UNKNOWN',accept,()=>{},markers)
    .catch(()=>new Response('',{status:503}));
  event.respondWith(result);
  event.waitUntil(result.then(async()=>{
    await sleep(1);
    await Promise.all(pending.map(k=>receipts.put(k,'1')));
  }));
});
