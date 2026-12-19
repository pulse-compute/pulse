'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { nativeResponseBody } = require('../../../packages/provider-node/src/server/native-response.js');
const { Readable } = require('node:stream');
const root = path.resolve(__dirname, '../../..');
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-node01-local-'));
async function main() {
try {
  await require('./production-admission.cjs')();
  await require('./production-observation-ages.cjs')();
  await require('./production-observation.cjs')();
  const body = nativeResponseBody({chunks: [Buffer.from([0, 255]), new Uint8Array([128]), 'é']});
  assert.deepEqual(Buffer.from(await new Response(body).arrayBuffer()), Buffer.from([0, 255, 128, 195, 169]));
  assert.equal(await new Response(nativeResponseBody({chunks: []})).text(), '');
  assert.equal(await new Response(nativeResponseBody(Readable.from([Buffer.from('node')]))).text(), 'node');
  const web = new ReadableStream({start(c) {c.enqueue(new Uint8Array([7])); c.close();}});
  assert.equal(nativeResponseBody(web), web);
  assert.equal(nativeResponseBody('plain'), 'plain');
  const manifest = require('../../../release/pulse-release-manifest.json');
  fs.mkdirSync(path.join(cwd, 'node_modules/@pulse-compute'), {recursive:true});
  for (const entry of manifest.packages) fs.symlinkSync(path.join(root, entry.dir), path.join(cwd, 'node_modules',entry.name),'dir');
  fs.symlinkSync(path.dirname(require.resolve('typescript/package.json')),path.join(cwd,'node_modules/typescript'),'dir');
  fs.writeFileSync(path.join(cwd,'package.json'), JSON.stringify({private:true,dependencies:Object.fromEntries(['pulse','assets','cli','provider-node'].map(name=>['@pulse-compute/'+name,manifest.releaseVersion]))}));
  fs.copyFileSync(path.join(__dirname,'node01-fixture.cjs'),path.join(cwd,'fixture.cjs'));
  const result=spawnSync(process.execPath,['fixture.cjs'],{cwd,stdio:'inherit',timeout:120000});
  if(result.error)throw result.error;
  if(result.status!==0)throw new Error('NODE-01 fixture failed: '+result.status);
  const codecs=spawnSync(process.execPath,[path.join(__dirname,'node-build-schema-codecs.cjs')],{cwd,stdio:'inherit',timeout:120000});
  if(codecs.error)throw codecs.error;
  if(codecs.status!==0)throw new Error('Node build schema codecs failed: '+codecs.status);
  const partitions=spawnSync(process.execPath,[path.join(__dirname,'node-admission-fixture.cjs')],{cwd,stdio:'inherit',timeout:30000});
  if(partitions.error)throw partitions.error;
  if(partitions.status!==0)throw new Error('Node admission partitions failed: '+partitions.status);
} finally { fs.rmSync(cwd,{recursive:true,force:true}); }

}
main().catch(error => { console.error(error); process.exitCode = 1; });
