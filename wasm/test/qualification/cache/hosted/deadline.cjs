'use strict';
// Isolate timeouts from delivery POP, service chaining, TTL hits and KV.
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {once}=require('node:events');
const {launch}=require('./local.cjs');
const {call,roles}=require('./matrix.cjs');
const {hash,digest}=require('./build.cjs');
const verify=require('../verify.cjs');

async function main(bundle,output) {
  const receipt=verify(bundle,digest);
  const rows=[];
  let trial;
  const server=http.createServer((req,res)=>{
    if (!trial) { res.writeHead(403); res.end(); return; }
    const {phase,delay,key,operations}=trial;
    const name=req.url.slice(1);
    operations.push(name);
    res.setHeader('cache-control','no-store');
    if (['current','verify'].includes(name)) res.setHeader('x-winner',key);
    const parts={a:'edition',b:'·',c:key,d:'·✓',value:'edition·'+key+'·✓'};
    setTimeout(()=>res.end(parts[name]||''),name===phase?delay:0);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    for(const role of roles) {
      const app=receipt.artifacts.find(a=>a.id===role);
      const runner=await launch(path.join(bundle,app.file),'http://127.0.0.1:'+server.address().port);
      try {
        for(const phase of [role==='live'?'a':'value','verify']) {
          for(const delay of [0,1150,1150,1150]) {
            const key='app:tenant:object:audience:html:r'+rows.length+':schema:utf8';
            trial={phase,delay,key,operations:[]};
            const {bytes,status,ms}=await call(runner.service.baseUrl,role,{headers:{'x-access':'test'}});
            const answer=bytes.equals(Buffer.from('edition·'+key+'·✓'))?'match':
              !bytes.length?'empty':bytes.equals(Buffer.from('Gateway Timeout'))?'timeout':'other';
            const ok=trial.operations.includes(phase) && (delay?
              status===504 && answer==='timeout':status===200 && answer==='match');
            rows.push({role,wasmSha256:app.sha256,phase,delay,operations:trial.operations,
              status,ms,length:bytes.length,answer,sha256:hash(bytes),ok});
          }
        }
      } finally { trial=undefined; await runner.close(); }
    }
  } finally { server.close(); }
  fs.writeFileSync(output,JSON.stringify({lane:'viceroy',digest,rows},null,2)+'\n',{flag:'wx'});
  const failed=rows.filter(r=>!r.ok);
  console.log('Deadline checks',rows.length,'failures',failed.length);
  if(failed.length) process.exitCode=1;
}
main(...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
