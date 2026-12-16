// A separate diagnostic series. Keep trial IDs disjoint from BOUND-05.
export function schedule(budget) {
  if (![1000,2000].includes(budget)) throw Error('Unexpected budget');
  const rows = [];
  let next = budget===2000 ? 2100 : 6100;
  const append = (trial,mode,kind,extra={})=>rows.push({
    id:String(++next),budget,trial,mode,kind,...extra
  });
  // Cross policy-state reads with content coordination. Rotate the first
  // variant between rounds. Every invocation still authorizes and rechecks.
  for (let trial=1;trial<=5;trial++) {
    for (const delay of [40,700,1450]) for (let i=0;i<4;i++) {
      const mask=(i+trial-1)%4;
      append(trial,'owner','probe',{delay,policyKV:!!(mask&1),coordination:!!(mask&2)});
    }
  }
  for (const mode of ['remaining350','remaining200','4028']) for (let trial=1;trial<=5;trial++) {
    for (const kind of trial%2 ? ['sync','bounded','probe'] : ['probe','bounded','sync'])
      append(trial,mode,kind);
  }
  return rows;
}
const tests = new Map([...schedule(2000),...schedule(1000)].map(t=>[t.id,t]));
export function lookup(id) { return tests.get(id); }
