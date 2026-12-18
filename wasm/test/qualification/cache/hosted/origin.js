// Disposable synthetic origin for the four unmodified CACHE-04A artifacts.
// The only store linked here belongs to this run. Never embed a Fastly token.
import { KVStore } from 'fastly:kv-store';
import { env } from 'fastly:env';

const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
const respond = (status,body='',headers={}) => new Response(body,{status,
  headers:{...headers,'cache-control':'private, no-store','surrogate-control':'no-store'}});
async function accepts(value,expected) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('')===expected;
}

async function handle(req, lifetime) {
  const store = new KVStore('receipts');
  const op = new URL(req.url).pathname.slice(1);
  const keys = async prefix => (await store.list({prefix})).list;
  if (op==='ready') return respond(200,'origin-04b');
  if (req.method==='POST') {
    if (!await accepts(req.headers.get('x-control')||'','CONTROL_SHA256')) return respond(403);
    if (op==='phase') {
      // The runner serializes phase updates. Receipt writes use unique keys.
      const phase = await req.text();
      if (!/^s![0-9]{4}![a-z]+![a-zA-Z0-9:._-]{1,118}$/.test(phase)) return respond(400);
      await store.put('s!0000!active',phase);
      return respond(200,'set');
    }
    if (op==='receipts') {
      const id = await req.text();
      if (!/^\d{4}$/.test(id)) return respond(400);
      return respond(200,JSON.stringify(await keys('r!'+id+'!')));
    }
    if (op==='drain') {
      const rows = (await keys('r')).slice(0,24);
      const items = rows.length ? rows : (await keys('s')).slice(0,24);
      if (!items.every(k=>/^[rs]!\d{4}!/.test(k))) return respond(409);
      await Promise.all(items.map(k=>store.delete(k)));
      return respond(200,String(items.length));
    }
    return respond(404);
  }
  if (req.method!=='GET' || !['current','verify','value','a','b','c','d'].includes(op)) return respond(404);
  const policy = op==='current'||op==='verify';
  const [access,epoch,client] = (req.headers.get('x-access')||'').split('.');
  if (policy && (!await accepts(access,'ACCESS_SHA256') || !/^\d{2}$/.test(client))) return respond(403);
  const entry = await store.get('s!0000!active');
  const state = entry && await entry.text();
  if (!state) return respond(403);
  const [,id,mode,key] = state.split('!');
  if (policy && epoch!==id) return respond(409);
  const pop = env('FASTLY_POP') || 'LOCAL';
  const event = ['r',id,op,policy?client:'xx',pop,Date.now(),crypto.randomUUID()].join('!');
  lifetime.waitUntil(store.put(event,'1'));
  if (policy) {
    if (mode==='deny' || (op==='verify' && (mode==='revoke' || mode==='follower' && client==='01')))
      return respond(403);
    if (mode==='wait' && op==='current' && client==='01') await sleep(550);
    return respond(200,'',{'x-winner':mode==='change' && op==='verify'?key+'x':key});
  }
  const delay = {burst:75,follower:450,wait:750,interrupt:1450}[mode];
  if (delay) await sleep(delay);
  const parts = ['edition','·',key,'·✓'];
  return respond(200,mode==='corrupt'?'broken':op==='value'?parts.join(''):parts['abcd'.indexOf(op)]);
}
addEventListener('fetch',event=>event.respondWith(handle(event.request,event).catch(error=>{
  const reason = String(error.message).split(':')[0];
  const stage = ['list','put','get','delete','text','digest'].includes(reason)?reason:'operation';
  return respond(503,stage);
})));
