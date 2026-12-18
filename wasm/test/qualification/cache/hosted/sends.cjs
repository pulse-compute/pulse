'use strict';
// Count actual guest sends on the two uncached controls under a virtual clock.
// No inference about individual hostcalls is possible from HTTP status alone.
const fs=require('node:fs');
const path=require('node:path');
const {digest,root}=require('./build.cjs');
const {origin}=require('../routes.cjs');
const {executeFastlyNativePlatformCapabilities:execute}=
  require(path.join(root,'packages/provider-fastly/src/testing/native-platform-capabilities-host.js'));
const bundle=process.argv[2];
const receipt=require('../verify.cjs')(bundle,digest);
const key='app:tenant:object:audience:html:r1:schema:utf8';
const winner={headers:{'x-winner':key}};
const rows=[];
for(const role of ['live','prepared']) {
  const app=receipt.artifacts.find(a=>a.id===role);
  const wasm=fs.readFileSync(path.join(bundle,app.file));
  for(const phase of [role==='live'?'a':'value','verify']) {
    for(const delay of [0,1150]) {
      const fixtures={current:winner,verify:winner,a:{body:'edition'},b:{body:'·'},c:{body:key},
        d:{body:'·✓'},value:{body:'edition·'+key+'·✓'}};
      fixtures[phase]={...fixtures[phase],delayMs:delay};
      let trace,status=null,error=null;
      try {
        const result=execute(wasm,{
          request:{path:'/'+role,headers:{'x-access':'test'}},
          fixtures:Object.fromEntries(Object.entries(fixtures).map(([k,v])=>[origin+'/'+k,v])),
          attachReturningHost(host){trace=host.trace;}
        });
        status=result.response.status;
      } catch(e) {
        if(!/MOCK_(EXECUTION_FAILED|RESPONSE_NOT_SENT)$/.test(e.code)) throw e;
        error=e.code;
      }
      const sends=trace.filter(t=>t.name==='send_downstream').length;
      const timedOut=trace.some(t=>t.name==='select' && t.timedOut);
      const ok=sends===1 && status===(delay?504:200) && !error;
      rows.push({role,phase,delay,status,sends,timedOut,error,ok});
    }
  }
}
fs.writeFileSync(process.argv[3],JSON.stringify({lane:'injected',digest,rows},null,2)+'\n',{flag:'wx'});
console.log('Injected send checks',rows.length,'failures',rows.filter(r=>!r.ok).length);
if(rows.some(r=>!r.ok)) process.exitCode=1;
