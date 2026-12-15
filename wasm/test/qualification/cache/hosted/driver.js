// Isolated load generator. All requests use one of the four fixed QA backends.
import {KVStore} from 'fastly:kv-store';
import {env} from 'fastly:env';
import {CacheOverride} from 'fastly:cache-override';
const pause = ms=>new Promise(resolve=>setTimeout(resolve,ms));
const result = (status,value)=>new Response(JSON.stringify(value),{status,headers:{'cache-control':'private, no-store'}});
async function run(req) {
  const token=req.headers.get('x-control')||'';
  const buf=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
  if(req.method!=='POST'||Array.from(new Uint8Array(buf),x=>x.toString(16).padStart(2,'0')).join('')!=='CONTROL_SHA256')
    return result(403,null);
  const store = new KVStore('receipts');
  const {role,id,key,mode,n,repeat,remove} = await req.json();
  if(remove) {
    if(!Array.isArray(remove)||remove.length>32||!remove.every(k=>/^[sr]!\d{4}!/.test(k))) return result(400,null);
    await Promise.all(remove.map(k=>store.delete(k)));
    return result(200,remove.length);
  }
  if (!['transaction','simple','live','prepared'].includes(role) || ![1,2,12].includes(n)
    || typeof id!=='string' || !/^\d{4}$/.test(id) || !/^[a-z]+$/.test(mode) || !/^[a-zA-Z0-9:._-]{1,118}$/.test(key))
    return result(400,null);
  const access = req.headers.get('x-access');
  await store.put('s!0000!active',['s',id,mode,key].join('!'));
  const start=Date.now();
  async function sample(index) {
    const at=Date.now();
    try {
      const response=await fetch('https://'+role+'.test/'+role,{backend:role,
        cacheOverride:new CacheOverride('pass'),headers:{'x-access':access+'.'+id+'.'+String(index).padStart(2,'0'),
          'fastly-debug':'1','cache-control':'no-cache'}});
      const bytes=new Uint8Array(await response.arrayBuffer());
      const expected=new TextEncoder().encode('edition·'+key+'·✓');
      const match=bytes.length===expected.length && bytes.every((b,i)=>b===expected[i]);
      const ms=Date.now()-at;
      const text=new TextDecoder().decode(bytes);
      const code=['denied','changed','invalid','lookup failed','fill failed','Gateway Timeout'].includes(text)?text:'other';
      // Only release a single POP. A raw node name can contain private data.
      const served=response.headers.get('x-served-by')||'';
      const site=served.length<=160 && /^cache-[a-z0-9-]+-([A-Z0-9]{3,8})$/.exec(served.trim());
      // Classify unexpected bodies without retaining a prefix or a payload.
      const detail={};
      if (!match && code==='other') {
        detail.length=bytes.length;
        detail.expectedLength=expected.length;
        detail.shape=!bytes.length?'empty':bytes.length<expected.length && bytes.every((b,i)=>b===expected[i])
          ?'prefix':'different';
        const hash=await crypto.subtle.digest('SHA-256',bytes);
        detail.sha256=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
      }
      return {status:response.status,answer:match?'match':code,ms,at,...detail,
        pop:site?site[1]:null};
    } catch { return {status:0,answer:'transport',at,ms:Date.now()-at,pop:null}; }
  }
  const group=(offset)=>Promise.all(Array.from({length:n},(_,i)=>sample(i+offset)));
  const first = mode==='wait'?await Promise.all([pause(455).then(()=>sample(0)),sample(1)]):
    mode==='follower'?await Promise.all([sample(0),pause(140).then(()=>sample(1))]):await group(0);
  const boundary=Date.now();
  const next=repeat?await group(n):[];
  const edge=env('FASTLY_POP');
  return result(200,{id,start,boundary,first,next,edge:edge && /^[A-Z0-9]{3,8}$/.test(edge)?edge:null});
}
addEventListener('fetch',event=>event.respondWith(run(event.request).catch(()=>result(503,null))));
