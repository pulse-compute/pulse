'use strict';
// Recheck the original two transport receipts against their own bundle.
// This comparison deliberately leaves fresh hosted qualification separate.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {load,hash,assertCoverage}=require('./bundle.cjs');
module.exports=function review(directory) {
  const installed=load(directory);
  const archive=path.join(__dirname,'../../release/rc-h04/live');
  const read=name=>fs.readFileSync(path.join(archive,'terminal-'+name+'.json'));
  const old=JSON.parse(read('installed'));
  const result=JSON.parse(read('qualification'));
  const local=JSON.parse(read('local')), hosted=JSON.parse(read('hosted-4'));
  assert.equal(result.bundleSha256,hash(read('installed')));
  assert.deepEqual(old.candidate,result.candidate);
  assert.equal(result.status,'passed');
  for (const [lane,r] of [['local',local],['hosted',hosted]]) {
    assertCoverage(r,lane);
    assert.equal(hash(JSON.stringify(r)),result[lane+'ReceiptSha256']);
    assert.equal(r.bundleSha256,result.bundleSha256);
    for (const c of r.cases) assert.equal(c.artifactSha256,old.artifacts.find(a=>a.id===c.id).sha256);
  }
  const map=items=>items.map(({id,sha256,bytes})=>({id,sha256,bytes})).sort((a,b)=>a.id.localeCompare(b.id));
  assert.deepEqual(map(installed.data.artifacts),map(old.artifacts),'Terminal or control Wasm drift');
  for (const d of hosted.deployments) assert.equal(d.artifactSha256,old.artifacts.find(a=>a.id===d.id).sha256);
  return {original:result.bundleSha256,source:old.candidate.sourceRevision,
    local:local.cases.length,hosted:hosted.cases.length,matchingArtifacts:map(old.artifacts),
    installed:installed.sha256,freshHosted:false};
};
