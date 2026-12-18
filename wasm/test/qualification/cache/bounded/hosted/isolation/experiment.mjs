import { lookup } from './plan.mjs';
import { trial as run, key, reply, sleep } from '../protocol.mjs';

const flag = (id,stage)=>'s!'+id+'!'+stage;
async function until(markers,k,limit) {
  const end = Date.now()+limit;
  for (let n=0;n<150;n++) {
    if (await markers.has(k)) return true;
    if (Date.now()>=end) return false;
    await sleep(5);
  }
  return false;
}

// Policy calls carry an authenticated synthetic trial ID. The unchanged
// content fetch carries no ID, so every cell retains one active-state read.
export async function origin(req,store,pop,accept,retain,markers) {
  const start = Date.now();
  const op = new URL(req.url).pathname.slice(1);
  if (op==='ready') return reply(200,'bound-05');
  if (!['current','verify','pending','value'].includes(op)) return reply(404);
  const [access,epoch,who,adjust='0'] = (req.headers.get('x-access')||'').split('.');
  const content = op==='value';
  if (!content && (!await accept(access) || !/^\d{2}$/.test(who) || !/^\d{1,3}$/.test(adjust) ||
      Number(adjust)>100)) return reply(403);
  let t = content ? null : lookup(epoch);
  if (content || t?.policyKV) {
    const state = await store.get('s!0000!active');
    if (!state) return reply(409);
    const current = JSON.parse(await state.text());
    if (!content && current.id!==epoch) return reply(409);
    t = lookup(current.id);
  }
  if (!t) return reply(409);
  const {id,mode,budget,kind} = t;
  const revoke = mode==='4028';
  const remaining = mode.startsWith('remaining');
  const winner = revoke ? key(id).replace(':schema:',':revoke:') : key(id);
  const client = content ? 'xx' : who;
  const event = stage=>retain(store.put(['r',id,stage,client,pop,Date.now(),crypto.randomUUID()].join('!'),'1'));
  const held = flag(id,'held'), revoked = flag(id,'revoked');
  event(op);
  if (content) {
    if (mode==='owner') {
      if (t.coordination && !await store.get(held)) await store.put(held,'1');
      await sleep(t.delay);
    } else {
      await markers.set(held);
      if (revoke && kind==='probe') {
        if (!await until(markers,revoked,350)) return reply(503);
        event('released');
      } else if (revoke) {
        await sleep(65);
        await markers.set(revoked);
      } else await sleep(700);
    }
    return reply(200,'edition·'+winner+'·✓');
  }
  if (op==='pending') {
    if (!revoke || kind!=='probe' || who!=='01' || !await markers.has(held)) return reply(403);
    await markers.set(revoked);
    event('ack');
    return reply(200);
  }
  if (op==='current' && (remaining || revoke) && (who==='01'||who==='02')) {
    // Avoid polling before the delayed owner can even start.
    if (remaining) await sleep(budget-Number(mode.slice(9))-300);
    if (!await until(markers,held,Math.min(700,budget))) return reply(503);
    if (remaining) {
      // Subtract elapsed coordination and the predeclared median entry cost.
      // The guest trace, never the requested sleep, determines acceptance.
      const delay = budget-Number(mode.slice(9))-Number(adjust)-(Date.now()-start);
      if (delay>0) await sleep(delay);
    }
  }
  if (op==='verify' && revoke && who==='01') {
    // Missing or evicted evidence must never authorize a protected response.
    if (!await markers.has(revoked)) return reply(503);
    event('denial');
    return reply(403);
  }
  return reply(200,'',{'x-winner':winner,'x-cache-mode':'enabled',
    'x-wait-policy':remaining && who==='01'?'optional':'required'});
}

export async function trial(input,store,fetchApp,access,edge) {
  const t = lookup(input.id);
  if (!t || ['budget','mode','kind'].some(k=>input[k]!==t[k])) throw Error('Unknown schedule');
  const stages = new Map();
  const capture = async token=>{
    const index = Number(token.split('.').at(-1));
    const response = await fetchApp(t.mode.startsWith('remaining') ? token+'.'+input.calibration : token);
    const phases = response.headers.get('x-b05-stages')||'';
    if (/^-?\d{1,12}(,-?\d{1,12}){8}$/.test(phases)) stages.set(index,phases.split(',').map(Number));
    return response;
  };
  const r = await run(t,store,capture,access,edge,{leadMs:275,single:t.mode==='owner'});
  for (const s of [...r.cold,...r.warm]) s.phases = stages.get(s.index) || null;
  return r;
}
