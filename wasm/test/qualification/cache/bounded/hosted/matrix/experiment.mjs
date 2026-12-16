import { schedule as original } from '../schedule.mjs';
import { trial as run, key, reply, sleep } from '../protocol.mjs';

// One serial schedule per isolated origin. Preserve all historical pairings.
export const schedule = budget=>original(budget,2300);
// Separate keys for a one-shot check after the hosted version switch.
export const preflight = schedule(1000).filter(t=>t.mode==='4029' && t.trial===1)
  .map(t=>({...t,id:String(Number(t.id)-500),calibration:0}));
const tests = new Map([...schedule(2000),...schedule(1000),...preflight].map(t=>[t.id,t]));
const flag = (id,stage)=>'s!'+id+'!'+stage;
const active = 's!0000!active';
async function until(markers,k,limit) {
  const end=Date.now()+limit;
  for (let i=0;i<150 && Date.now()<end;i++) {
    if (await markers.has(k)) return true;
    await sleep(5);
  }
  return false;
}

export async function origin(req,store,pop,accept,retain,markers) {
  const start=Date.now(), op=new URL(req.url).pathname.slice(1);
  if (op==='ready') return reply(200,'bound-05');
  const policy=['current','pending','verify','launch','dropped','prime','held'].includes(op);
  if (!policy && !['value','a','b','c','d'].includes(op)) return reply(404);
  const [access,epoch,who,adjust='0']=(req.headers.get('x-access')||'').split('.');
  if (policy && (!await accept(access) || !/^\d{2}$/.test(who) ||
      !/^\d{1,3}$/.test(adjust) || Number(adjust)>100)) return reply(403);
  // The candidate sends no epoch header on content reads. Use one
  // immutable activation key per trial. The driver runs in ascending ID
  // order and drains between budgets. The largest schedule uses 173 keys in one page.
  let id=epoch;
  if (!policy || op==='prime') {
    // The hosted JS binding rejected a prefix ending in '!'. Query the
    // single-letter namespace, then require the exact key shape below.
    const {list,cursor}=await store.list({prefix:'s',noSync:false,limit:200});
    if (cursor || !list.length || list.length>173 ||
        list.some(k=>!/^s!\d{4}!active$/.test(k) || !tests.has(k.slice(2,6)))) return reply(409);
    id=list.sort().at(-1).slice(2,6);
    if (op==='prime') return reply(who==='00' && id===epoch?200:409);
  }
  const t=tests.get(id);
  if (!t) return reply(409);
  const {mode,budget,kind}=t;
  const revoke=mode==='4028', remaining=mode.startsWith('remaining');
  const burst=mode==='prompt'||mode==='slow';
  if (op==='held') {
    if (who!=='00' || !(burst || revoke)) return reply(403);
    return reply(await until(markers,flag(id,'held'),700)?200:503);
  }
  if (op==='launch') {
    if (who!=='00' || !(remaining || mode==='4031')) return reply(403);
    await sleep(remaining?budget-Number(mode.slice(9))-275:455);
    return reply(200);
  }
  if (op==='dropped') {
    if (who!=='00' || mode!=='slow' || kind!=='probe' || !await markers.has(flag(id,'held')))
      return reply(403);
    await markers.set(flag(id,'dropped'));
    return reply(200);
  }
  const winner=revoke ? key(id).replace(':schema:',':revoke:') : key(id);
  const event=(stage,client=policy?who:'xx')=>
    retain(store.put(['r',id,stage,client,pop,Date.now(),crypto.randomUUID()].join('!'),'1'));
  const held=flag(id,'held'), revoked=flag(id,'revoked');
  event(op);
  if (!policy) {
    const parts=['edition','·',winner,'·✓'];
    if (op!=='value') return kind==='live'?reply(200,parts['abcd'.indexOf(op)]):reply(409);
    if (revoke || burst || remaining) await markers.set(held);
    if (revoke && kind==='probe') {
      if (!await until(markers,revoked,350)) return reply(503);
      event('released');
    } else if (revoke) {
      await sleep(65);
      await markers.set(revoked);
    } else if (mode==='slow' && kind==='probe') {
      // The driver writes this single-use flag only after all 11 pending
      // probes returned with ownership released. Never shorten the delay.
      await sleep(700);
      if (!await markers.has(flag(id,'dropped'))) return reply(503);
      event('barrier','00');
    } else if (mode==='interrupt' || mode==='4029') {
      if (!await markers.has(held)) {
        await markers.set(held);
        await sleep(mode==='interrupt'?budget+450:1450);
      }
    } else if (burst || remaining || mode==='4031') {
      await sleep(mode==='prompt'?40:mode==='4031'?750:700);
    }
    return reply(200,parts.join(''));
  }
  if (op==='pending') {
    if (!revoke || kind!=='probe' || who!=='01' || !await markers.has(held)) return reply(403);
    await markers.set(revoked);
    event('ack');
    return reply(200);
  }
  const follower=Number(who)>0 && Number(who)<12;
  if (op==='current' && follower) {
    if (mode==='4031' && who==='01') await sleep(550);
    if (remaining) await sleep(budget-Number(mode.slice(9))-300);
    if ((burst || remaining || revoke) && !await until(markers,held,700)) return reply(503);
    if (remaining) {
      const left=budget-Number(mode.slice(9))-Number(adjust)-(Date.now()-start);
      if (left>0) await sleep(left);
    }
  }
  if (op==='verify') {
    if (mode==='cancel' && who==='00') return reply(403);
    if (revoke && who==='01') {
      if (!await markers.has(revoked)) return reply(503);
      event('denial');
      return reply(403);
    }
  }
  const optional=remaining && who==='01' || burst && follower && Number(who)<=5;
  return reply(200,'',{'x-winner':winner,'x-cache-mode':'enabled',
    'x-wait-policy':optional?'optional':'required'});
}

// Only poll the authenticated, read-only admission barrier. No retry of
// a KV write, application request, pending signal, or measured response.
export async function admit(signal) {
  const checks=[];
  for (let i=0;i<6;i++) {
    if (i) await sleep(100);
    let status=0;
    try {status=await signal('prime');} catch { /* no response */ }
    checks.push(status);
    if (status===200 || ![0,409,429,503,504].includes(status)) break;
  }
  return checks;
}

export async function trial(input,store,fetchApp,access,edge,signal) {
  const t=tests.get(input.id);
  if (!t || ['budget','mode','kind'].some(k=>input[k]!==t[k])) throw Error('Unknown schedule');
  const stages=new Map();
  const capture=async token=>{
    const index=Number(token.split('.').at(-1));
    const response=await fetchApp(t.mode.startsWith('remaining')?token+'.'+input.calibration:token);
    const header=response.headers.get('x-b05-stages')||'';
    if (/^-?\d{1,12}(,-?\d{1,12}){8}$/.test(header)) stages.set(index,header.split(',').map(Number));
    return response;
  };
  let admission;
  const state={async put(k) {
    if (k===flag(t.id,'dropped')) return signal('dropped');
    if (k!==active) throw Error('Unknown driver state');
    await store.put(flag(t.id,'active'),'1');
    admission=await admit(signal);
    if (admission.at(-1)!==200) throw Error('Active trial unavailable');
  }};
  // Launch only the owner initially. Waiting followers must not occupy
  // all origin connections before the owner reaches the content handler.
  let held=null;
  const afterOwner=async()=>{
    try {held=await signal('held');} catch {held=0;}
  };
  const r=await run(t,state,capture,access,edge,{leadMs:275,launch:()=>signal('launch'),afterOwner});
  for (const s of [...r.cold,...r.recovery,...r.warm]) s.phases=stages.get(s.index)||null;
  return {...r,admission,held};
}
