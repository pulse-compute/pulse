'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { acceptanceToolchain } = require('../acceptance-toolchain.cjs');
const { verify } = require('../upload-01/local.cjs');

async function main() {
  const tc = acceptanceToolchain();
  const { createIncomingBodyOwnership } = require('../../../../packages/runtime/src/host.js');
  let taken = 0;
  const transport = { uploadInput() { taken++; return {}; }, cancel() {} };
  const owner = createIncomingBodyOwnership(transport);
  const foreign = createIncomingBodyOwnership(transport);
  const conflict = { code: 'PULSE_REQUEST_BODY_OWNERSHIP' };
  assert.throws(() => foreign.claimUpload(owner.marker()), conflict);
  owner.claimUpload(owner.marker());
  owner.takeUpload();
  assert.throws(() => owner.takeUpload(), conflict);
  await owner.close();
  assert.throws(() => owner.claimUpload(owner.marker()), conflict);
  const structured = createIncomingBodyOwnership(transport);
  structured.structured();
  assert.throws(() => structured.claimUpload(structured.marker()), conflict);
  assert.equal(taken, 1);
  const cwd = fs.mkdtempSync(path.join(__dirname, '.consumer-'));
  const source = fs.readFileSync(path.join(__dirname, 'consumer.ts'), 'utf8');
  const target = {accessId:'fixture-id', secret:'fixture-secret', region:'us-east-1'};
  const secrets = {AUTHORIZE:'allowed', S3_ACCESS_KEY_ID:target.accessId, S3_SECRET_ACCESS_KEY:target.secret};
  const payload = Buffer.alloc(65537, 255);
  payload[1] = 0;
  const origin = 'https://objects.example.invalid';
  const objectPath = '/o1-fixture/proof';
  const writes = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(req.headers['x-amz-content-sha256'], 'UNSIGNED-PAYLOAD');
    assert.equal(req.headers['content-type'], 'application/octet-stream');
    writes.push({bytes:Buffer.concat(chunks), signature:verify(req.method, req.url, req.headers, target)});
    res.writeHead(200, {'content-length':0, etag:'"fixture"'}).end();
  });
  const original = https.request;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    // Replace only the wire destination. Exercise Node's raw HTTP writer,
    // acknowledgement parsing and SigV4 verification against a loopback origin.
    https.request = (url, opts) => {
      assert.equal(url, origin + objectPath);
      return http.request({ ...opts, hostname:'127.0.0.1', port:server.address().port, path:objectPath });
    };
    const packageScope = path.join(cwd, 'node_modules', '@pulse-compute');
    fs.mkdirSync(packageScope, { recursive: true });
    for (const name of ['pulse', 's3']) {
      fs.symlinkSync(path.resolve(__dirname, '../../../../packages', name), path.join(packageScope, name), 'dir');
    }
    fs.mkdirSync(path.join(cwd,'src'));
    fs.mkdirSync(path.join(cwd,'.pulse'));
    const entry = path.join(cwd,'src/index.ts');
    fs.writeFileSync(entry, source);
    const bindings = structuredClone(require('../o1/bindings.json'));
    const config = {pulse:{entry:'src/index.ts',strict:false,crypto:['SHA-256','HMAC-SHA256']}};
    for (const host of ['node','fastly']) {
      bindings[host].maxDurationMs = 2000;
      bindings[host].bindings.s3.objects.maxUploadBytes = payload.length;
      for (const kind of ['javascript','native']) config[host+kind] = {host,target:kind,[host]:{...bindings[host],...(host==='fastly' && kind==='javascript' ? {maxDurationMs:undefined} : {})}};
    }
    config.fastlynative.fastly.maxDurationMs = 1000;
    config.fastlynative.fastly.bindings.s3.objects.timeoutMs = 100;
    fs.writeFileSync(path.join(cwd,'.pulse/config.ts'), "import { defineConfig } from '@pulse-compute/pulse'; export default defineConfig(_=>("+JSON.stringify(config)+"));");
    const project = profile => tc.resolveProject({cwd,profile});
    assert.equal(tc.inspectProject(project('fastlyjavascript')).provider.targetSupport.project.status,'blocked');
    const inspected = tc.inspectProject(project('nodejavascript')).provider.targetSupport;
    assert.equal(inspected.project.status, 'eligible', JSON.stringify(inspected));
    const js = tc.prepareJavascriptApplication(project('nodejavascript')).loaded.application;
    const compiled = tc.compileNativeProjectInMemory(project('nodenative'));
    const runNode = tc.driver.prepareNativeExecution({nativeArtifact:compiled.native,applicationPlan:compiled.plan});
    const fastly = tc.compileFastly(project('fastlynative'));
    require('./abi-cases.cjs').deadlineCases(tc, fastly.wasm, secrets, config.fastlynative.fastly);
    const fixture = {status:200, headers:{'content-length':'0',etag:'"fixture"'}, body:''};
    for (const mode of ['nodejavascript','nodenative','fastlynative']) {
      for (const length of [payload.length+1, payload.length]) {
        const headers = [['content-length',String(length)],['x-object-key','proof']];
        const request = {method:'POST',headers,body:payload};
        let value;
        if (mode === 'fastlynative') {
          const result = tc.executeFastlyNativePlatformCapabilities(fastly, {request:{...request,path:'/'}, secrets,
            secretStore:'app_secrets', fixtures:{[origin+objectPath]:fixture}, bodyWriteChunkBytes:997,
            onOutboundRequest(outbound) {
              const headers = Object.fromEntries(outbound.headers);
              assert.equal(headers['x-amz-content-sha256'], 'UNSIGNED-PAYLOAD');
              assert.equal(headers['content-type'], 'application/octet-stream');
              assert(verify(outbound.method, objectPath, headers, target));
            }});
          value = JSON.parse(result.response.body);
          assert.equal(result.outboundRequests.length,Number(length===payload.length));
          if (result.outboundRequests.length) {
            const outbound = result.outboundRequests[0];
            assert.deepEqual(outbound.bodyBytes, payload);

          }
        } else {
          const opts = {secrets,s3:bindings.node.bindings.s3,liveFetch:true,maxDurationMs:2000};
          const before = writes.length;
          if (mode === 'nodenative') {
            const result = await runNode({...opts,request:{...request,path:'/'},providerAdapter:require('../../../../packages/provider-node/src/runtime/canonical-api-runtime.js').createNodeProviderAdapter()});
            value = JSON.parse(result.response.body);
          } else {
            const response = await tc.executeNodeJavascriptApplication(js,new Request('https://app.example/',request),opts);
            value = await response.json();
          }
          assert.equal(writes.length-before,Number(length===payload.length));
          if (writes.length>before) { assert.deepEqual(writes.at(-1).bytes,payload); assert(writes.at(-1).signature); }
        }
        assert.deepEqual(value,length===payload.length ? {status:'stored',byteLength:length,etag:'"fixture"'} : {status:'not-stored',reason:'too-large'},mode);
      }
    }
    const { createNodeLauncher } = require('@pulse-compute/provider-node/server');
    for (const target of ['javascript', 'native']) {
      const build = tc.buildProject(project('node' + target));
      assert.equal(build.status, 'built');
      const launcher = createNodeLauncher({ target, buildDir: build.outDir, secrets,
        s3:bindings.node.bindings.s3, networkFetch:true, port:0, maxRequestBodyBytes:1024 });
      try {
        const {address} = await launcher.start();
        const response = await fetch('http://127.0.0.1:' + address.port + '/', {
          method:'POST', body:payload, headers:{'x-object-key':'proof'}
        });
        assert.equal(response.status, 200, target);
        assert.deepEqual(await response.json(), {status:'stored', byteLength:payload.length, etag:'"fixture"'}, target);
        assert.deepEqual(writes.at(-1).bytes, payload);
      } finally { await launcher.close(); }
    }
    let pulls = 0;
    const unread = new ReadableStream({pull() { pulls++; }}, {highWaterMark:0});
    const beforeDenial = writes.length;
    const denied = await tc.executeNodeJavascriptApplication(js,
      new Request('https://app.example/', {method:'POST', body:unread, duplex:'half'}), {
        s3:bindings.node.bindings.s3, secrets:{...secrets, AUTHORIZE:'denied'}, liveFetch:true
      });
    assert.equal(denied.status, 403);
    assert.equal(writes.length, beforeDenial);
    assert.equal(pulls, 0);
    for (const bad of [
      source.replace('const result = await', 'const marker = ctx.req.body(); const result = await').replace('key, ctx.req.body()', 'key, marker'),
      source.replace('const result = await s3.putBody', 'await ctx.req.text(); const result = await s3.putBody'),
      source.replace("await s3.putBody(ctx, 'objects', key, ctx.req.body())","await ctx.parallel({ upload:s3.putBody(ctx, 'objects', key, ctx.req.body()) })")
    ]) {
      fs.writeFileSync(entry,bad);
      assert.throws(() => tc.compileNativeProjectInMemory(project('nodenative')));
      assert.throws(() => tc.buildProject(project('nodejavascript')));
    }
    console.log('Public putBody passed on Node JavaScript, Node Native and Fastly Native; unsupported forms refused.');
  } finally {
    https.request = original;
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(cwd,{recursive:true,force:true});
  }
}
main().catch(err=>{console.error(err,err.diagnostics);process.exitCode=1;});
