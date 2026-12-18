// Reuse the frozen IDs, deadlines, held-owner protocol and probe instructions.
// Keep both budgets live on different backends so a version switch cannot mix them.
import { schedule, trial as timed, origin as timedOrigin, admit } from '../bounded/hosted/matrix/experiment.mjs';
export {sleep} from '../bounded/hosted/protocol.mjs';
import { reply } from '../bounded/hosted/protocol.mjs';

export const roles = {2000:{bounded:'transaction',probe:'prepared'},1000:{bounded:'simple',probe:'live'}};
export const sites = ['iad','lhr'];
const plan=[];
for (const budget of [2000,1000]) {
  for (const t of schedule(budget)) {
    if (!['bounded','probe'].includes(t.kind)) continue;
    if (!['prompt','slow','4028','cancel','interrupt'].includes(t.mode) || t.trial>4) continue;
    plan.push({...t,site:sites[(t.trial-1)%2],calibration:0});
  }
}

// Mirror the same keys at both sites. Only one dimension changes at a time.
// Each step is a separate invocation of the unchanged installed application.
const scenarios = [
  ['base','base'], ['tenant','tenant'], ['audience','audience'], ['representation','representation'],
  ['return','base'], ['wrong-tenant','tenant'], ['wrong-audience','audience'],
  ['revoked-hit','base'], ['changed-hit','base'], ['still-warm','base'],
  ['seed-old','old'], ['advance','new'], ['stale-link','old'], ['recheck-new','new'],
  ['rollback','old'], ['restore','new'], ['bypass','new'],
  ['revoked-miss','withdrawn'], ['retry-withdrawn','withdrawn'],
  ['changed-miss','moving'], ['retry-moving','moving'],
  ['stale-value','integrity'], ['retry-integrity','integrity'],
  ['expired-old','old'], ['rewarmed-old','old']
];
let serial=8000;
for (const budget of [2000,1000]) for (const [mode,variant] of scenarios) for (const site of sites) {
  plan.push({id:String(++serial),budget,kind:'bounded',mode,site,variant});
}
export {plan};
const index=new Map(plan.map(t=>[t.id,t]));
export function winner(t) {
  const v=t.variant;
  const tenant=v==='tenant'?'tenant2':'tenant1';
  const audience=v==='audience'?'group2':'group1';
  const representation=v==='representation'?'json':'html';
  const item=['base','tenant','audience','representation'].includes(v)?'item':
    ['old','new'].includes(v)?'document':v;
  return ['review',tenant,item,audience,representation,v==='new'||v==='integrity'?'r2':'r1','v1','utf8'].join(':');
}
export const bytes = t=>'edition·'+winner(t)+'·✓';
export function policy(t,op) {
  // The signed-in fixture principal is bound to the case ID. Derive
  // permission separately from the requested publication.
  const [,tenant,,audience]=winner(t).split(':');
  const allowedTenant=t.mode==='wrong-tenant'?'tenant1':tenant;
  const allowedAudience=t.mode==='wrong-audience'?'group1':audience;
  if (tenant!==allowedTenant || audience!==allowedAudience || t.mode==='stale-link') return reply(403);
  if (op==='verify' && t.mode.startsWith('revoked-')) return reply(403);
  const moved=op==='verify' && t.mode.startsWith('changed-');
  return reply(200,'',{'x-winner':moved?winner(t).replace(':r1:',':r2:'):winner(t),
    'x-cache-mode':t.mode==='bypass'?'disabled':'enabled','x-wait-policy':'required'});
}

export async function origin(req,store,pop,accept,retain,markers) {
  const op=new URL(req.url).pathname.slice(1);
  const [token,epoch,who]=(req.headers.get('x-access')||'').split('.');
  let t=index.get(epoch);
  let listing;
  if (op==='value' || op==='prime') {
    listing=await store.list({prefix:'s',noSync:false,limit:200});
    const {list,cursor}=listing;
    if (cursor || !list.length || list.length>plan.length ||
        list.some(k=>!/^s!\d{4}!active$/.test(k) || !index.has(k.slice(2,6)))) return reply(409);
    t=index.get(list.sort().at(-1).slice(2,6));
    if (op==='prime' && t.id!==epoch) return reply(409);
  }
  if (!t || !t.variant) {
    const routed=listing?{list:async()=>listing,put:(...args)=>store.put(...args)}:store;
    return timedOrigin(req,routed,pop,accept,retain,markers);
  }
  if (op!=='value' && (who!=='00' || !await accept(token))) return reply(403);
  if (op==='prime') return reply(200);
  if (!['current','verify','value'].includes(op)) return reply(404);
  retain(store.put(['r',t.id,op,op==='value'?'xx':who,pop,Date.now(),crypto.randomUUID()].join('!'),'1'));
  if (op!=='value') return policy(t,op);
  return reply(200,t.mode==='stale-value'?bytes(t).replace(':r2:',':r1:'):bytes(t));
}

export async function trial(t,store,fetchApp,access,edge,signal) {
  if (!t.variant) return timed(t,store,fetchApp,access,edge,signal);
  await store.put('s!'+t.id+'!active','1');
  const admission=await admit(signal);
  if (admission.at(-1)!==200) throw Error('Unconfirmed admission');
  const start=Date.now();
  // Untrusted client input must not override the winner from current policy.
  const hint=t.mode==='recheck-new'?{'x-winner':winner({...t,variant:'old'}),'x-revision':'r1'}:{};
  const response=await fetchApp(access+'.'+t.id+'.00',hint);
  const body=new Uint8Array(await response.arrayBuffer());
  const expected=new TextEncoder().encode(bytes(t));
  const text=new TextDecoder().decode(body);
  const answer=body.length===expected.length && body.every((v,i)=>v===expected[i])?'match':
    ['denied','changed','invalid'].includes(text)?text:'other';
  const served=/^cache-[a-z0-9-]+-([A-Z0-9]{3,8})$/.exec((response.headers.get('x-served-by')||'').trim());
  const value=response.headers.get('x-result');
  return {id:t.id,edge,admission,pop:served?served[1]:null,status:response.status,
    label:['filled','hit','bypass'].includes(value)?value:null,answer,size:body.length,
    private:response.headers.get('cache-control')==='private, no-store',ms:Date.now()-start};
}
