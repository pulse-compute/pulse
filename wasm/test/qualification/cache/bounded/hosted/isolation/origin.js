import { KVStore } from 'fastly:kv-store';
import { SimpleCache } from 'fastly:cache';
import { env } from 'fastly:env';
import { origin } from './isolation/experiment.mjs';

async function accept(value) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('')==='ACCESS_SHA256';
}
// Single-use, service-local test signals. Absence invalidates the proof.
// Durable event receipts remain separate from the timed handshake.
const markers = {
  async has(k) {
    const entry = SimpleCache.get(k);
    return entry!==null && await entry.text()==='1';
  },
  async set(k) {
    const entry = await SimpleCache.getOrSet(k,async()=>({value:'1',ttl:15}));
    if (await entry.text()!=='1') throw Error('Invalid marker');
  }
};
addEventListener('fetch',event=>event.respondWith(origin(event.request,new KVStore('receipts'),
  env('FASTLY_POP')||'UNKNOWN',accept,p=>event.waitUntil(p),markers).catch(()=>new Response('',{status:503}))));
