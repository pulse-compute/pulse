import { CacheOverride } from 'fastly:cache-override';
import { trial as measure } from './experiment.mjs';

// A JS timer can run after a concurrent backend fetch has already expired.
// Use a separate backend response as the wakeup. The helper derives its
// delay from the authenticated schedule, never from caller-supplied ticks.
export async function trial(t,store,fetchApp,access,edge) {
  async function signal(op) {
    const response=await fetch('https://origin.test/'+op,{backend:'origin',
      cacheOverride:new CacheOverride('pass'),headers:{'x-access':access+'.'+t.id+'.00'}});
    await response.arrayBuffer();
    if (response.status!==200) throw Error('Unconfirmed signal');
  }
  return measure(t,store,fetchApp,access,edge,signal);
}
