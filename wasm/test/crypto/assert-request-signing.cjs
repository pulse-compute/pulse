'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHmac, randomBytes } = require('node:crypto');
const { acceptanceToolchain } = require('../s3/acceptance-toolchain.cjs');
const { executeFastlyJavascriptApplication } = require('../../../packages/provider-fastly/src/javascript/runtime-host.js');

async function main() {
  const t = acceptanceToolchain();
  const cwd = fs.mkdtempSync(path.join(__dirname, '.sign-'));
  try {
    fs.mkdirSync(path.join(cwd, 'node_modules/@pulse-compute'), { recursive: true });
    for (const name of ['pulse', 'crypto']) fs.symlinkSync(path.resolve(__dirname, '../../../packages', name), path.join(cwd, 'node_modules/@pulse-compute', name), 'dir');
    fs.mkdirSync(path.join(cwd, '.pulse'));
    fs.writeFileSync(path.join(cwd, 'index.ts'), `import {Pulse} from '@pulse-compute/pulse'
import {crypto} from '@pulse-compute/crypto'
const app=new Pulse({auto:true})
app.post('/',async ctx=>{
  const first=await crypto.randomHandle(ctx)
  if(first.status!=='ok') return ctx.text('unavailable',{status:503})
  const second=await crypto.randomHandle(ctx)
  if(second.status!=='ok') return ctx.text('unavailable',{status:503})
  const message=await ctx.req.text()
  const proof=await crypto.signMacText(ctx,message,{algorithm:'HS256',key:{type:'secret',binding:'PROOF_KEY'}})
  if(proof.status!=='ok') return ctx.text(proof.status,{status:422})
  return ctx.json({first:first.value,second:second.value,tag:proof.tag},
    {headers:[['set-cookie','__Host-test='+first.value+'; Path=/; Secure; HttpOnly']]})
})
export default app`);
    const config = { pulse: { entry: 'index.ts', strict: false, crypto: ['HMAC-SHA256'] } };
    for (const host of ['node', 'fastly']) for (const target of ['native', 'javascript']) {
      config[host+'-'+target] = { host, target, schemas:{maxBytes:1048576}, ...(host === 'fastly' ? { fastly: { bindings: { secretStore: 'app_secrets' } } } : {}) };
    }
    fs.writeFileSync(path.join(cwd,'.pulse/config.ts'),"import {defineConfig} from '@pulse-compute/pulse';export default defineConfig(_=>("+JSON.stringify(config)+"))");
    const project = profile => t.resolveProject({ cwd, profile });
    const fastly = t.compileFastly(project('fastly-native'));
    const native = project('node-native'), node = t.compileNativeProjectInMemory(native);
    const js = t.prepareJavascriptApplication(project('node-javascript'));
    for (const profile of ['node-javascript','fastly-javascript']) assert.equal(t.inspectProject(project(profile)).provider.targetSupport.project.status,'eligible',profile);
    const secret = randomBytes(32).toString('hex');
    const seen = new Set();
    for (const mode of ['fastly-native','node-native','node-javascript','fastly-javascript']) {
      for (const [body,key,expected] of [['',secret,200],['💡\r\n\0é',secret,200],['hi','x'.repeat(31),422],['é'.repeat(32769),secret,422]]) {
        const request = {method:'POST',path:'/',url:'https://mac.test/',body};
        const secrets = {PROOF_KEY:key};
        let result;
        if (mode === 'node-native') result = await t.executeCanonicalNativeModule(node.native,t.driver.executionOptions(native.providerConfig,{request,secrets,strict:false,maxRequestBodyBytes:1048576,maxStructuredBodyBytes:1048576}));
        else if (mode === 'fastly-native') {
          result = t.executeFastlyNativePlatformCapabilities(fastly,{request,secrets,secretStore:'app_secrets'});
          const e = result.instance.exports;
          const pointer = e.pulse_crypto_bytes_frame_v1();
          assert.ok(new Uint8Array(e.memory.buffer,pointer,73760).every(byte=>byte===0));
        } else {
          const execute = mode === 'node-javascript' ? t.executeNodeJavascriptApplication : executeFastlyJavascriptApplication;
          const trace = [];
          const response = await execute(js.loaded.application,new Request(request.url,{method:'POST',body}),{strict:false,maxRequestBodyBytes:1048576,maxStructuredBodyBytes:1048576,
            capabilities:{secret:()=>key},bindings:{secretStore:'app_secrets'},apis:{SecretStore:class{async get(){return {plaintext:()=>key}}}},onEffectObservation:e=>trace.push(e)});
          result = {response:{status:response.status,body:await response.text()},trace};
        }
        const {response} = result;
        assert.equal(response.status,expected,mode+' '+response.status);
        const log = JSON.stringify([result.trace,result.logs]);
        assert.ok(!log.includes(key));
        if (expected === 422) {
          assert.equal(response.body,key === secret ? 'too-large' : 'invalid-key');
          continue;
        }
        const {first,second,tag} = JSON.parse(response.body);
        if (mode === 'fastly-native') {
          assert.ok(response.headers.some(([name,value])=>name==='set-cookie' && value.includes(first)));
          assert.ok(result.trace.some(e=>e.header?.[0]==='set-cookie' && e.header[1]==='[REDACTED]'));
        }
        assert.equal(tag, createHmac('sha256',key).update(body).digest('hex'));
        assert.ok(!log.includes(tag));
        for (const value of [first,second]) {
          assert.equal(Buffer.from(value,'base64url').length,32);
          assert.equal(Buffer.from(value,'base64url').toString('base64url'),value);
          assert.ok(!log.includes(value) && !seen.has(value));
          seen.add(value);
        }
      }
      console.log('ok - '+mode+' request signing and random handles');
    }
    // Exercise all 16 possible final nibbles of a 32-byte base64url value.
    for (let i = 0; i < 16; i++) {
      const bytes = Buffer.alloc(32, 0xe0 + i);
      const result = t.executeFastlyNativePlatformCapabilities(fastly, {
        request: {method:'POST',path:'/',url:'https://mac.test/',body:'fixture'},
        secrets: {PROOF_KEY:secret}, randomBytes: () => bytes
      });
      const pair = JSON.parse(result.response.body);
      assert.equal(pair.first,bytes.toString('base64url'));
      assert.equal(pair.second,bytes.toString('base64url'));
    }
    for (const randomBytes of [()=>new Uint8Array(31),()=>{ throw Error('unavailable'); }]) {
      const result = t.executeFastlyNativePlatformCapabilities(fastly,{request:{method:'POST',path:'/',url:'https://mac.test/'},randomBytes});
      assert.equal(result.response.status,503);
      assert.equal(result.response.body,'unavailable');
      assert.ok(!result.trace.some(item=>item.module==='fastly_secret_store'));
    }
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
}
main().catch(error=>{console.error(error);process.exitCode=1});
