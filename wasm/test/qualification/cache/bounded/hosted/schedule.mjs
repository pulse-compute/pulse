const kinds = ['sync','bounded','probe'];
function schedule(budget, offset=0) {
  const cases = [];
  let id = (budget === 2000 ? 1000 : 5000) + offset;
  const add = (mode,trial,kind) => cases.push({id:String(++id),budget,kind,mode,trial});
  for (let n=1;n<=5;n++) add('1001',n,'live');
  for (const mode of ['prompt','slow','remaining350','remaining200','cancel','interrupt','4028','4029','4031']) {
    for (let n=1;n<=(['prompt','slow'].includes(mode)?10:5);n++) {
      for (const kind of n%2 ? kinds : [...kinds].reverse()) add(mode,n,kind);
    }
  }
  return cases;
}
export {schedule,kinds};
