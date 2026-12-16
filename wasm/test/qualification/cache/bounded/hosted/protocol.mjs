// Shared between the hosted helpers and the local HTTP rehearsal.
// The policy credential reaches only the three authorization endpoints.
export const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
export const key = id => 'app:tenant:object:audience:html:p' + id + ':schema:utf8';
const flag = (id,stage) => 's!' + id + '!' + stage;
export const reply = (status,body='',headers={}) => new Response(body,{status,
  headers:{...headers,'cache-control':'private, no-store','surrogate-control':'no-store'}});

async function waitFor(store,marker,ms) {
  const until = Date.now()+ms;
  for (let i=0; i<32; i++) {
    if (await store.get(marker)) return true;
    if (Date.now() >= until) break;
    await sleep(10);
  }
  return false;
}

export async function origin(req,store,pop,accept,retain) {
  const op = new URL(req.url).pathname.slice(1);
  if (op==='ready') return reply(200,'bound-05');
  if (!['current','pending','verify','value','a','b','c','d'].includes(op)) return reply(404);
  const policy = ['current','pending','verify'].includes(op);
  const [access,epoch,who] = (req.headers.get('x-access') || '').split('.');
  if (policy && (!await accept(access) || !/^\d{2}$/.test(who))) return reply(403);
  const state = await store.get('s!0000!active');
  if (!state) return reply(403);
  const {id,mode,budget,kind,winner} = JSON.parse(await state.text());
  if (policy && epoch !== id) return reply(409);
  const client = policy ? who : 'xx';
  const event = stage => store.put(['r',id,stage,client,pop,Date.now(),crypto.randomUUID()].join('!'),'1');
  const mark = stage => store.put(flag(id,stage),'1');
  const gate = (stage,ms) => waitFor(store,flag(id,stage),ms);
  retain(event(op));
  if (op==='pending') {
    if (mode!=='4028' || kind!=='probe' || client!=='01' || !await store.get(flag(id,'held'))) return reply(403);
    await mark('revoked');
    retain(event('ack'));
    return reply(200);
  }
  if (policy) {
    const follower = who==='01' || who==='02';
    if (op==='current') {
      if (mode==='4031' && who==='01') await sleep(550);
      if (mode.startsWith('remaining') && follower)
        await sleep(Math.max(0,budget-Number(mode.slice(9))));
      if ((mode==='prompt' || mode==='slow' || mode==='4028' || mode.startsWith('remaining')) &&
          Number(who)>0 && Number(who)<12 && !await gate('held',budget)) return reply(503);
    } else {
      if (mode==='cancel' && who==='00') return reply(403);
      if (mode==='4028' && who==='01') {
        if (await store.get(flag(id,'revoked'))) retain(event('denial'));
        return reply(403);
      }
      if (mode==='slow' && who==='00' && kind==='probe') {
        if (await gate('dropped',200)) retain(event('barrier'));
      }
    }
    return reply(200,'',{'x-winner':winner,'x-cache-mode':'enabled',
      'x-wait-policy':(mode==='slow' || mode==='prompt' || mode.startsWith('remaining')) &&
        Number(who)>0 && Number(who)<= (mode.startsWith('remaining') ? 1 : 5) ? 'optional' : 'required'});
  }
  const first = op==='value' && !await store.get(flag(id,'held'));
  if (first) {
    await mark('held');
    if (mode==='4028') {
      if (kind==='probe') {
        if (await gate('revoked',350)) retain(event('released'));
      } else {
        await sleep(65);
        await mark('revoked');
      }
    }
    const delay = {prompt:40,slow:700,remaining350:700,remaining200:700,
      interrupt:budget+450,'4029':1450,'4031':750}[mode];
    if (delay) await sleep(delay);
  }
  const parts = ['edition','·',winner,'·✓'];
  return reply(200,op==='value' ? parts.join('') : parts['abcd'.indexOf(op)]);
}

export async function trial(t,store,fetchApp,access,edge,{leadMs=100,single=false,launch=sleep,afterOwner}={}) {
  const {id,kind,budget,mode} = t;
  const winner = mode==='4028' ? key(id).replace(':schema:',':revoke:') : key(id);
  await store.put('s!0000!active',JSON.stringify({...t,winner}));
  const expected = new TextEncoder().encode('edition·'+winner+'·✓');
  const start = Date.now();
  const sample = async index => {
    const at = Date.now();
    try {
      const res = await fetchApp(access+'.'+id+'.'+String(index).padStart(2,'0'));
      const bytes = new Uint8Array(await res.arrayBuffer());
      const text = new TextDecoder().decode(bytes);
      const match = bytes.length===expected.length && bytes.every((v,i)=>v===expected[i]);
      const answer = match ? 'match' : ['omitted','unavailable','denied','Gateway Timeout','failed','invalid','changed'].includes(text) ? text : 'other';
      const served = /^cache-[a-z0-9-]+-([A-Z0-9]{3,8})$/.exec((res.headers.get('x-served-by')||'').trim());
      const label = res.headers.get('x-result');
      const header = res.headers.get('x-b05') || '';
      const trace = /^-?\d{1,12}(,-?\d{1,12}){12}$/.test(header) ? header.split(',').map(Number) : null;
      return {index,status:res.status,answer,bytes:bytes.length,ms:Date.now()-at,offset:at-start,
        pop:served ? served[1] : null,label:['hit','filled','timeout','skipped','bypass'].includes(label)?label:null,trace};
    } catch { return {index,status:0,answer:'transport',bytes:0,ms:Date.now()-at,offset:at-start,pop:null,label:null,trace:null}; }
  };
  const burst = mode==='slow' || mode==='prompt';
  let cold;
  if (mode==='4031') cold = await Promise.all([launch(455).then(()=>sample(0)),sample(1)]);
  else if (mode.startsWith('remaining')) cold = await Promise.all([
    launch(budget-Number(mode.slice(9))-leadMs).then(()=>sample(0)),sample(1),sample(2)]);
  else if (burst || mode==='4028') {
    const owner = sample(0);
    if (afterOwner) await afterOwner();
    const others = await Promise.all(Array.from({length:burst?11:2},(_,i)=>sample(i+1)));
    if (mode==='slow' && kind==='probe' && others.every(x=>x.trace?.[2]===0 && x.trace[7]===1))
      await store.put(flag(id,'dropped'),'1');
    cold = [await owner,...others];
  } else cold = [await sample(0)];
  const recovery = [];
  if (['interrupt','cancel','4029'].includes(mode)) {
    if (mode!=='cancel') await sleep(550);
    recovery.push(await sample(12));
  }
  const warm = single || mode==='1001' ? [] : await Promise.all(Array.from({length:burst?12:1},(_,i)=>sample(i+13)));
  return {id,edge,cold,recovery,warm};
}
