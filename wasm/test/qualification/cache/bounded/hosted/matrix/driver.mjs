import { CacheOverride } from 'fastly:cache-override';
import { trial as measure } from './experiment.mjs';

// A JS timer can run after a concurrent backend fetch has already expired.
// Use a separate backend response as the wakeup. The helper derives its
// delay from the authenticated schedule, never from caller-supplied ticks.
export async function trial(t,store,fetchApp,access,edge) {
  if (t.mode==='readiness' && t.id==='0000' && t.kind!=='live') {
    return Promise.all(Array.from({length:12},async()=>{
      const start=Date.now();
      let status=0,denied=false;
      try {
        const r=await fetchApp('unauthenticated');
        status=r.status;
        denied=status===403 && await r.text()==='denied';
      } catch { /* Retain transport failure. */ }
      return {status,denied,ms:Date.now()-start};
    }));
  }
  let stage='setup';
  const writer={async put(k,v) {
    stage='active-write';
    await store.put(k,v);
    stage='prime';
  }};
  async function signal(op) {
    stage=op;
    const response=await fetch('https://origin.test/'+op,{backend:'origin',
      cacheOverride:new CacheOverride('pass'),headers:{'x-access':access+'.'+t.id+'.00'}});
    await response.arrayBuffer();
    if (op==='prime' || op==='held') {
      if (response.status===200) stage='sample';
      return response.status;
    }
    if (response.status!==200) throw Error('Unconfirmed signal');
  }
  try {return await measure(t,writer,fetchApp,access,edge,signal);}
  catch {return {id:t.id,failure:'driver',stage};}
}
