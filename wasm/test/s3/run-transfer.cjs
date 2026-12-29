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
  rows.push({...copy,body:' \t'+copy.body.replace('<ETag>', '<ETag\n>').replace('new','n&#101;w')+'\r\n',expected:{status:'copied'}});
  for(const body of [copy.body+'&#32;', '&#x20;'+copy.body, copy.body+'\u00a0',
    copy.body.replace('<ETag>', '<ETag\u00a0>'),copy.body.replace('</ETag>', '</ETag\u00a0>'),
    '','<Error/>','<CopyObjectResult><ETag>a</ETag><Error/></CopyObjectResult>',
    '<CopyObjectResult><ETag>x</ETag>','<CopyObjectResult/>','x'.repeat(16385)]) rows.push({...copy,body,expected:unknown});
  rows.push(...require('./copy-xml-cases.cjs')(copy, unknown));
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
// A soft operation timeout may resume the handler. A failed or regressing
// request clock must not resume it, even if the very next sample is valid.
function verifyDeleteClock(api, fastly, bindings) {
  const {endpoint, bucket} = bindings.s3.objects;
  const origin = endpoint + '/' + bucket + '/';
  const ack = {status:204, body:'', headers:[['content-length','0']]};
  const deleted = {status:'deleted'};
  let executions = 0;
  for (const [phase, fault, delayMs = 10] of [
    ['normal', null], ['normal', null, 80],
    ['before', 'error'], ['before', 'regress'], ['after', 'error'], ['after', 'regress']
  ]) {
    const sends = [];
    let selected = false, samples = 0, injectedAt;
    const {response, monotonicMs, instance} = api.executeFastlyNativePlatformCapabilities(fastly, {
      request:{method:'POST', path:'/delete-pair'}, secrets, secretStore:bindings.secretStore,
      clockUnixSeconds:1369353600, secretDelayMs:25,
      fixtures:{['DELETE '+origin+'first']:{...ack, delayMs}, ['DELETE '+origin+'second']:ack},
      onOutboundRequest: req => sends.push(req.url),
      asyncSelectFault() { if (sends.length) selected = true; },
      monotonicClock(now) {
        // The resolver checks admission before the S3 waiter samples time.
        const before = phase === 'before';
        if (fault && sends.length && (before ? !selected : selected) && ++samples === (before ? 2 : 1)) {
          injectedAt = now;
          return fault === 'error' ? {status:1} : {nanoseconds:0n};
        }
        return {nanoseconds:BigInt(now)*1000000n};
      }
    });
    const label = [phase, fault, delayMs].join('/');
    if (fault) {
      assert.equal(injectedAt, phase === 'before' ? 50 : 60, label);
      assert.deepEqual(sends, [origin+'first'], label);
      assert.equal(response.status, 504, label);
      assert.equal(instance.exports.pulse_fastly_request_expired(), 1, label);
      assert.equal(monotonicMs, injectedAt, label);
    } else {
      assert.deepEqual(sends, [origin+'first', origin+'second'], label);
      assert.equal(response.status, 200, label);
      assert.deepEqual(JSON.parse(response.body), {
        first:delayMs === 10 ? deleted : {status:'unknown', reason:'timeout'}, second:deleted
      }, label);
      assert.equal(monotonicMs, delayMs === 10 ? 110 : 150, label);
    }
    executions++;
  }
  return executions;
}

// Observe the first wait on the dispatched origin handle, excluding request-body
// reads. The final result alone cannot detect a generic wait consuming the budget.
function verifyDeadlines(api, project) {
  const { bindings, maxDurationMs } = project.providerConfig;
  const { endpoint, bucket, timeoutMs } = bindings.s3.objects;
  const budget = Math.min(timeoutMs, maxDurationMs);
  const fastly = api.compileFastly(project);
  const list = {route:'/list',method:'GET',status:200,body:
    '<ListBucketResult><Name>o1-fixture</Name><EncodingType>url</EncodingType><Prefix/>'+
    '<MaxKeys>1</MaxKeys><IsTruncated>false</IsTruncated><KeyCount>0</KeyCount></ListBucketResult>'};
  let executions = 0;
  for (const [row, success] of [[copy,'copied'],[prefix,'found'],[list,'listed'],[head,'found'],
    [{route:'/delete',method:'DELETE',status:204,body:''},'deleted'],
    [{route:'/get',method:'GET',status:200,body:'hello'},'found'],
    [{route:'/put',method:'PUT',status:200,body:''},'stored']]) {
    const key = row === head ? 'stage/one' : row === list ? '?encoding-type=url&list-type=2&max-keys=1&prefix=' : 'objects/new';
    const request = {method:'POST',path:row.route,body:JSON.stringify(row.input || {})};
    for (const delayMs of [0, 50, 100, 101, 250, 1500]) {
      const label = [row.route, timeoutMs, maxDurationMs, delayMs].join('/');
      const fixtures = { [row.method+' '+endpoint+'/'+bucket+'/'+key]: {
        delayMs, status:row.status, body:row.body, headers:row.headers || [['content-length',String(Buffer.byteLength(row.body))]]
      }};
      const { trace, response, monotonicMs } = api.executeFastlyNativePlatformCapabilities(fastly,
        {request, fixtures, secrets, secretStore:bindings.secretStore, clockUnixSeconds:1369353600});
      const sends = trace.filter(t => t.name === 'send_async');
      assert.equal(sends.length, 1, label);
      const waits = trace.filter(t => t.name === 'select' && t.handles.includes(sends[0].pendingHandle));
      assert.deepEqual(waits.map(t => t.timeout), [budget], label);
      assert.equal(monotonicMs, Math.min(delayMs, budget), label);
      assert.equal(response.status, delayMs >= maxDurationMs && maxDurationMs <= timeoutMs ? 504 : 200, label);
      if (response.status === 200) {
        const value = JSON.parse(response.body);
        if (delayMs < budget) assert.equal(value.status, success, label);
        else assert.deepEqual(value, {status: ['PUT','DELETE'].includes(row.method) ? 'unknown' : 'failed', reason:'timeout'}, label);
      }
      executions++;
    }
  }
  return {executions, clockExecutions:timeoutMs < maxDurationMs ? verifyDeleteClock(api, fastly, bindings) : 0};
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
  const deadlines = ['binding-first','request-first'];
  for (const name of deadlines) {
    const profile = structuredClone(config['fastly-native']);
    profile.fastly.maxDurationMs = name === 'binding-first' ? 1000 : 100;
    profile.fastly.bindings.s3.objects.timeoutMs = name === 'binding-first' ? 100 : 1000;
    config[name] = profile;
  }
  fs.writeFileSync(path.join(cwd,'.pulse/config.ts'),`import {defineConfig} from '@pulse-compute/pulse'\nexport default defineConfig((_scope)=>(${JSON.stringify(config)}))`);
  const projects=Object.fromEntries(Object.keys(config).filter(k=>k!=='pulse').map(profile=>[profile,api.resolveProject({cwd,profile})]));
  const probes = deadlines.map(name => verifyDeadlines(api, projects[name]));
  const deadlineExecutions = probes.reduce((sum, row) => sum + row.executions, 0);
  const clockExecutions = probes.reduce((sum, row) => sum + row.clockExecutions, 0);
  assert.equal(deadlineExecutions, 84);
  assert.equal(clockExecutions, 6);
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
  const evidence={status:'passed',cases:cases().length,executions,deadlineExecutions,clockExecutions,targets:['node-native','node-javascript','fastly-native']};
  if(!options.quiet) console.log(JSON.stringify(evidence));
  return evidence;
 } finally { if(!options.cwd) fs.rmSync(cwd,{recursive:true,force:true}); }
}
module.exports={main};
if(require.main===module) main().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
