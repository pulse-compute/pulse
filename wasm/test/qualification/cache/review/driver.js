import { CacheOverride } from 'fastly:cache-override';
import { env } from 'fastly:env';
import { KVStore } from 'fastly:kv-store';
import { plan, roles } from './plan.mjs';
import { trial } from './launch.mjs';

function result(status,data) {
  return new Response(JSON.stringify(data),{status,headers:{'cache-control':'private, no-store'}});
}
async function handle(req) {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(req.headers.get('x-control')||''));
  if (Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')!=='CONTROL_SHA256')
    return result(403,null);
  const store=new KVStore('receipts');
  if (req.method==='POST') {
    const {remove}=await req.json();
    if (!Array.isArray(remove) || remove.length>32 || !remove.every(k=>/^[sr]!\d{4}!/.test(k))) return result(400,null);
    await Promise.all(remove.map(k=>store.delete(k)));
    return result(200,remove.length);
  }
  if (req.method!=='GET') return result(405,null);
  const route=new URL(req.url).pathname;
  // Separate driver and origin propagation from the application checks.
  // Never fetch a protected value or create a trial key during preflight.
  if (route==='/ping' || route==='/diagnostic') {
    const ping=route==='/ping';
    const sample=async()=>{
      const start=Date.now();
      try {
        const res=await fetch('https://origin.test/'+(ping?'ready':'current'),{
          backend:'origin',cacheOverride:new CacheOverride('pass'),
          headers:{'fastly-debug':'1','x-access':'unauthenticated'}});
        const body=await res.text();
        const served=/^cache-[a-z0-9-]+-([A-Z0-9]{3,8})$/.exec((res.headers.get('x-served-by')||'').trim());
        return {status:res.status,match:body===(ping?'bound-05':''),ms:Date.now()-start,pop:served?.[1]||null};
      } catch {return {status:0,match:false,ms:Date.now()-start,pop:null};}
    };
    return result(200,{edge:env('FASTLY_POP'),row:await Promise.all(Array.from({length:ping?1:12},sample))});
  }
  const ready=/^\/ready\/(1000|2000)\/(bounded|probe)$/.exec(route);
  const t=ready?{budget:Number(ready[1]),kind:ready[2],id:'0000',mode:'readiness'}:
    plan.find(row=>route==='/test/'+row.id);
  if (!t) return result(400,null);
  const backend=roles[t.budget][t.kind];
  const request=(token,hint)=>fetch('https://'+backend+'.test/page',{backend,
    cacheOverride:new CacheOverride('pass'),headers:{...hint,'x-access':token,'fastly-debug':'1','cache-control':'no-cache'}});
  const edge=env('FASTLY_POP');
  const row=await trial(t,store,request,req.headers.get('x-access'),edge);
  return result(200,ready?{edge,row}:row);
}
addEventListener('fetch',e=>e.respondWith(handle(e.request).catch(()=>result(503,null))));
