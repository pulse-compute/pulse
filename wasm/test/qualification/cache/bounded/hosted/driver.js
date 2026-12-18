import { KVStore } from 'fastly:kv-store';
import { env } from 'fastly:env';
import { CacheOverride } from 'fastly:cache-override';
import { trial } from './protocol.mjs';
const result = (status,value)=>new Response(JSON.stringify(value),{status,headers:{'cache-control':'private, no-store'}});
async function handle(req) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(req.headers.get('x-control')||''));
  if (req.method!=='POST' || Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('')!=='CONTROL_SHA256')
    return result(403,null);
  const store = new KVStore('receipts');
  const {id,mode,kind,budget,remove,calibration} = await req.json();
  if (remove) {
    if (!Array.isArray(remove)||remove.length>32||!remove.every(k=>/^[sr]!\d{4}!/.test(k))) return result(400,null);
    await Promise.all(remove.map(k=>store.delete(k)));
    return result(200,remove.length);
  }
  if (!['sync','bounded','probe','live'].includes(kind) || !/^\d{4}$/.test(id) ||
      !['prompt','slow','remaining350','remaining200','4028','4029','4031','1001','interrupt','cancel'].includes(mode) ||
      ![1000,2000].includes(budget)) return result(400,null);
  const backend = {sync:'simple',bounded:'transaction',probe:'prepared',live:'live'}[kind];
  const path = kind==='live' ? '/live' : '/page';
  const request = token=>fetch('https://'+backend+'.test'+path,{backend,cacheOverride:new CacheOverride('pass'),
    headers:{'x-access':token,'fastly-debug':'1','cache-control':'no-cache'}});
  return result(200,await trial({id,kind,mode,budget,calibration},store,request,req.headers.get('x-access'),env('FASTLY_POP')));
}
addEventListener('fetch',e=>e.respondWith(handle(e.request).catch(()=>result(503,null))));
