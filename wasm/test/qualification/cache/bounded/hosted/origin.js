import { KVStore } from 'fastly:kv-store';
import { env } from 'fastly:env';
import { origin } from './protocol.mjs';

async function accept(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('')==='ACCESS_SHA256';
}
addEventListener('fetch', event=>event.respondWith(origin(event.request,new KVStore('receipts'),
  env('FASTLY_POP') || 'UNKNOWN',accept,p=>event.waitUntil(p)).catch(()=>new Response('',{status:503}))));
