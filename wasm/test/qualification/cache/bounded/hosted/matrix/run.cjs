'use strict';
const assert=require('node:assert/strict');
const [mode,candidate,out]=process.argv.slice(2);
async function run() {
  assert(candidate && out && ['rehearse','qa','retire','verify-local','verify-hosted'].includes(mode));
  if (mode.startsWith('verify-')) {
    console.log(mode,require('../verify.cjs').verify(out,candidate,mode==='verify-local','matrix'));
    return;
  }
  await require('../qualify.cjs').main(mode,candidate,out,'matrix');
}
run().catch(e=>{
  console.error('Matrix incomplete',e.name,e.code||'',e.status||'');
  process.exitCode=1;
});
