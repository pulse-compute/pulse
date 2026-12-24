'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { acceptanceToolchain } = require('./acceptance-toolchain.cjs');
const root = path.resolve(__dirname, '../../..');
const secrets = { S3_ACCESS_KEY_ID: 'transfer-access-sentinel', S3_SECRET_ACCESS_KEY: 'transfer-secret-sentinel' };
const hash = body => crypto.createHash('sha256').update(body).digest('hex');
const digest = hash('fixture');
const ticket = {key:'stage/one',byteLength:536870912,contentType:'video/webm',sha256:digest};
const input = {source:'stage/é%2F test',tag:'"v1"'};
const copy = {route:'/copy',input,method:'PUT',status:200,body:'<CopyObjectResult><ETag>&quot;new&quot;</ETag></CopyObjectResult>'};
const head = {route:'/head',method:'HEAD',status:200,body:''};
const prefix = {route:'/prefix',input:{byteLength:512,limit:4},method:'GET',status:206,
  body:Buffer.from([255,0,128,1]),headers:[['content-length','4'],['content-range','bytes 0-3/512']]};
const failure = (reason,httpStatus) => ({status:'failed',reason,...(httpStatus?{httpStatus}:{})});
const unknown = {status:'unknown',reason:'protocol',httpStatus:200};
function cases() {
  const rows=[{route:'/sign',input:ticket},{...copy,expected:{status:'copied'}},
    {...head,headers:[['content-length','512'],['x-amz-meta-sha256',digest]],expected:{status:'found',byteLength:512,metadata:{sha256:digest}}},
    {...prefix,expected:{status:'found',byteLength:4,hex:'ff008001'}},
    {...prefix,input:{byteLength:4,limit:16},headers:[['content-length','4'],['content-range','bytes 0-3/4']],expected:{status:'found',byteLength:4,hex:'ff008001'}},
    {...copy,status:412,body:'changed',expected:{status:'not-copied',reason:'rejected',httpStatus:412}},
    {...copy,sendStatus:1,expected:{status:'unknown',reason:'transport'}},
    {...copy,status:503,expected:{status:'unknown',reason:'unavailable',httpStatus:503}},
    {...prefix,status:200,expected:failure('protocol',200)},
    {...prefix,body:Buffer.alloc(3),expected:failure('protocol',206)},
    {...prefix,body:Buffer.alloc(5),expected:failure('too-large',206)}];
  for(const extra of [{byteLength:0},{byteLength:0.5},{byteLength:536870913},{sha256:digest.toUpperCase()},
    {contentType:'x/y\nz'},{key:'other/key'},{key:'stage/a/b'},{key:'stage/'}])
    rows.push({route:'/sign',input:{...ticket,...extra},expected:failure('invalid-options')});
  for(const extra of [{source:'objects/new'},{source:'a/../b'},{tag:'*'},{tag:'W/"v1"'},{tag:'"a","b"'},{tag:'"bad\n"'}])
    rows.push({route:'/copy',input:{...input,...extra},expected:{status:'not-copied',reason:'invalid-options'}});
  for(const body of ['','<Error/>','<CopyObjectResult><ETag>a</ETag><Error/></CopyObjectResult>',
    '<CopyObjectResult><ETag>x</ETag>','<CopyObjectResult/>','x'.repeat(16385)]) rows.push({...copy,body,expected:unknown});
  for(const extra of [{limit:0},{limit:1048577},{byteLength:0},{byteLength:1.5}])
    rows.push({route:'/prefix',input:{...prefix.input,...extra},expected:failure('invalid-options')});
  for(const headers of [[],[prefix.headers[0]],[prefix.headers[1]],[...prefix.headers,prefix.headers[1]],
    [prefix.headers[0],['content-range','bytes 1-4/512']],[prefix.headers[0],['content-range','bytes 0-3/513']]])
    rows.push({...prefix,headers,expected:failure('protocol',206)});
  for(const values of [['bad'],[digest,digest]]) rows.push({...head,headers:[['content-length','512'],...values.map(v=>['x-amz-meta-sha256',v])],expected:failure('protocol',200)});
  return rows;
}

// Reconstruct the canonical request independently, including the declaration
// for an upload whose body never enters the handler.
function verify(url,method,h,extra,payload) {
  const date=h['x-amz-date'],scope=date.slice(0,8)+'/us-east-1/s3/aws4_request';
  const fields={host:new URL(url).host,'x-amz-content-sha256':payload,'x-amz-date':date,...extra};
  const names=Object.keys(fields).sort();
  for(const name of names) assert.equal(h[name],fields[name]);
  const canonical=[method,new URL(url).pathname,'',names.map(n=>n+':'+fields[n]+'\n').join(''),names.join(';'),payload].join('\n');
  let key='AWS4'+secrets.S3_SECRET_ACCESS_KEY;
  for(const part of scope.split('/')) key=crypto.createHmac('sha256',key).update(part).digest();
  const signature=crypto.createHmac('sha256',key).update(['AWS4-HMAC-SHA256',date,scope,hash(canonical)].join('\n')).digest('hex');
  assert(h.authorization==='AWS4-HMAC-SHA256 Credential='+secrets.S3_ACCESS_KEY_ID+'/'+scope+', SignedHeaders='+names.join(';')+', Signature='+signature);
}
async function main(options={}) {
 const api=acceptanceToolchain(options.packedRoot),cwd=options.cwd||fs.mkdtempSync(path.join(__dirname,'.transfer-'));
 try {
  fs.mkdirSync(path.join(cwd,'src'),{recursive:true});fs.mkdirSync(path.join(cwd,'.pulse'),{recursive:true});
  if(!options.packedRoot){fs.mkdirSync(path.join(cwd,'node_modules/@pulse-compute'),{recursive:true});for(const name of ['pulse','s3'])fs.symlinkSync(path.join(root,'packages',name),path.join(cwd,'node_modules/@pulse-compute',name),'dir');}
  fs.copyFileSync(path.join(__dirname,'transfer-consumer.ts'),path.join(cwd,'src/index.ts'));
  const bindings=structuredClone(require('./o1/bindings.json'));for(const provider of ['node','fastly'])Object.assign(bindings[provider].bindings.s3.objects,{timeoutMs:10000,maxTextBytes:1048576,signedUploadPrefix:'stage/'});
  const config={pulse:{entry:'src/index.ts',defaultProfile:'node-native',strict:false,crypto:['SHA-256','HMAC-SHA256']}};
  for(const provider of ['node','fastly'])for(const target of ['native','javascript'])config[`${provider}-${target}`]={host:provider,target,schemas:{maxBytes:12648448},[provider]:bindings[provider]};
  fs.writeFileSync(path.join(cwd,'.pulse/config.ts'),`import {defineConfig} from '@pulse-compute/pulse'\nexport default defineConfig((_scope)=>(${JSON.stringify(config)}))`);
  const projects=Object.fromEntries(Object.keys(config).filter(k=>k!=='pulse').map(profile=>[profile,api.resolveProject({cwd,profile})]));
  const node=api.compileNativeProjectInMemory(projects['node-native']),fastly=api.compileFastly(projects['fastly-native']),js=api.prepareJavascriptApplication(projects['node-javascript']);
  assert.equal(api.inspectProject(projects['fastly-javascript']).provider.targetSupport.project.status,'blocked');
  let executions=0;
  for(const row of cases())for(const mode of ['node-native','node-javascript','fastly-native']){
   const origin=bindings.node.bindings.s3.objects.endpoint+'/'+bindings.node.bindings.s3.objects.bucket+'/';
   const url=origin+(row.route==='/head'?'stage/one':'objects/new');
   const requests=[],fixtures={};
   if(row.method) fixtures[row.method+' '+url]={status:row.status,body:row.body,
     headers:row.headers||[['content-length',String(Buffer.byteLength(row.body))]],sendStatus:row.sendStatus};
   const onRequest=req=>{
     requests.push(req);
     assert.equal(req.url,url);
     assert.equal(req.method,row.method);
     const extra=req.method==='PUT'?{'x-amz-copy-source':'/o1-fixture/stage/%C3%A9%252F%20test',
       'x-amz-copy-source-if-match':input.tag}:req.method==='GET'?{range:'bytes=0-3'}:{};
     verify(url,req.method,Object.fromEntries(req.headers),extra,hash(''));
   };
   const fetchImplementation=async(target,init)=>{
     const f=fixtures[init.method+' '+target];
     onRequest({url:target,method:init.method,headers:Object.entries(init.headers)});
     if(f.sendStatus) throw Error('send loss');
     return {status:f.status,headers:f.headers,body:new Response(f.body).body};
   };
   const request={method:'POST',path:row.route,url:'https://app.example.test'+row.route,headers:[],body:JSON.stringify(row.input||{})};
   const execute=async()=>{let result;
   if(mode==='fastly-native')result=api.executeFastlyNativePlatformCapabilities(fastly,{request,fixtures,secrets,secretStore:bindings.fastly.bindings.secretStore,clockUnixSeconds:1369353600,onOutboundRequest:onRequest});
   else if(mode==='node-native')result=await api.executeCanonicalNativeModule(node.native,api.driver.executionOptions(projects[mode].providerConfig,{request,secrets,fetchImplementation,strict:false,maxStructuredBodyBytes:12648448}));
   else {const r=await api.executeNodeJavascriptApplication(js.loaded.application,new Request(request.url,{method:'POST',body:request.body}),{s3:bindings.node.bindings.s3,secrets,fetchImplementation,strict:false,maxStructuredBodyBytes:12648448});result={response:{status:r.status,body:await r.text()}};}
   return result;};
   const result=await execute();
   const label=row.route+'/'+mode+'/'+executions;
   assert.equal(result.response.status,200,label);
   const value=JSON.parse(result.response.body);
   if(row.expected) assert.deepEqual(value,row.expected,label);
   else {
     assert.equal(value.status,'signed',label);
     verify(origin+ticket.key,'PUT',{host:new URL(origin).host,authorization:value.authorization,
       'x-amz-date':value.amzDate,'x-amz-content-sha256':digest,'x-amz-meta-sha256':digest,
       'content-length':String(ticket.byteLength),'content-type':ticket.contentType},
       {'x-amz-meta-sha256':digest,'content-length':String(ticket.byteLength),'content-type':ticket.contentType},digest);
   }
   assert.equal(requests.length,row.method?1:0,label);
   const observations=JSON.stringify([result.trace,result.outboundRequests]);
   for(const privateField of ['Signature=','%C3%A9%252F%20test',secrets.S3_SECRET_ACCESS_KEY]) assert(!observations.includes(privateField));
   assert(!JSON.stringify(result).includes(secrets.S3_SECRET_ACCESS_KEY));
   executions++;
  }
  const evidence={status:'passed',cases:cases().length,executions,targets:['node-native','node-javascript','fastly-native']};
  if(!options.quiet) console.log(JSON.stringify(evidence));
  return evidence;
 } finally { if(!options.cwd) fs.rmSync(cwd,{recursive:true,force:true}); }
}
module.exports={main};
if(require.main===module) main().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
