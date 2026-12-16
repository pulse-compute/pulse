'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {sha,hash,root}=require('../hosted/build.cjs');
const {probe}=require('../bounded/hosted/build.cjs');
const {probePins}=require('../bounded/hosted/isolation/audit.cjs');
const {roles}=require('./plan.mjs');
const manifest=path.join(root,'release/pulse-release-manifest.json');
const source='f7d9d65585d05dfb4c69a93d2caf193c35e17af2';
const tree='295f680830a184516e35b30c4ab72b3817420021';
const appPins={2000:'40b22873b41032c10eb60872f5200147f7dfb7027ae62fdb87339bbb9c912ca4',
  1000:'14bcbca22b9840d228c088baf145c658cbc0c408b1bf1c55d78fed4c17d7d58a'};

function inspect(bundle,digest) {
  const receipt=require('../bounded/verify.cjs')(bundle,digest);
  assert.deepEqual(receipt.candidate,{sourceRevision:source,sourceTree:tree,workingTree:''});
  const release=JSON.parse(fs.readFileSync(manifest));
  const shape=items=>items.map(({name,version})=>[name,version]).sort();
  assert.deepEqual(shape(receipt.packages),shape(release.packages));
  assert.equal(new Set(receipt.packages.map(x=>x.name)).size,20);
  for (const p of receipt.fixtures) assert(!release.packages.some(x=>x.name===p.name));
  assert(!release.packages.some(x=>x.name==='@pulse-compute/fastly-cache'));
  const terminal=require('../../terminal/review.cjs')(path.join(bundle,'terminal'));
  const controls=['absent','unused','bare','unused-bounded'].map(id=>receipt.artifacts.find(a=>a.id===id));
  for (const k of ['bytes','importsSha256']) assert.equal(new Set(controls.map(a=>a[k])).size,1);
  assert(controls.every(a=>a.grant===null));
  for (const b of [2000,1000])
    assert.equal(receipt.artifacts.find(a=>a.id==='bounded-'+b).sha256,appPins[b]);
  return {source,tree,digest,manifest:sha(manifest),version:release.releaseVersion,
    packages:receipt.packages,fixtures:receipt.fixtures,terminal,controls:controls.map(({id,bytes,importsSha256})=>({id,bytes,importsSha256})),
    samePlan:receipt.samePlan,wrongGrantRejected:receipt.wrongGrantRejected,appPins,probePins};
}

function build(bundle,digest,dir,hosted) {
  const identity=inspect(bundle,digest);
  const random=()=>randomBytes(24).toString('hex');
  const config={digest,control:random(),access:random(),launch:true,files:{},versions:{}};
  for (const budget of [2000,1000]) {
    const result=probe(budget,dir,true);
    const {file,...pins}=result;
    assert.deepEqual(pins,probePins[budget]);
    const app={file:path.resolve(bundle,'bounded-'+budget+'.wasm'),sha256:appPins[budget]};
    // Local launch() assigns the four historical role names. Only the
    // bounded and probe endpoints receive trials.
    config.versions[budget]={transaction:app,prepared:result,simple:app,live:app};
    config.files[roles[budget].bounded]=app;
    config.files[roles[budget].probe]=result;
  }
  if (hosted) {
    const compiler=path.join(root,'packages/provider-fastly/node_modules/@fastly/js-compute/dist/cli/js-compute-runtime-cli.js');
    const staging=path.join(dir,'review');
    fs.mkdirSync(staging);
    fs.copyFileSync(path.join(__dirname,'plan.mjs'),path.join(staging,'plan.mjs'));
    const launch=fs.readFileSync(path.join(__dirname,'../bounded/hosted/matrix/driver.mjs'),'utf8');
    assert.equal(launch.split('./experiment.mjs').length,2);
    fs.writeFileSync(path.join(staging,'launch.mjs'),launch.replace('./experiment.mjs','./plan.mjs'));
    const at=path.join(dir,'bounded/hosted');
    fs.mkdirSync(path.join(at,'matrix'),{recursive:true});
    for (const name of ['protocol.mjs','schedule.mjs','matrix/experiment.mjs'])
      fs.copyFileSync(path.join(__dirname,'../bounded/hosted',name),path.join(at,name));
    for (const role of ['driver','origin']) {
      const src=path.join(staging,role+'.js'), file=src+'.wasm';
      const template=role==='driver'?'driver.js':'../bounded/hosted/matrix/origin.js';
      const input=fs.readFileSync(path.join(__dirname,template),'utf8').replace('./protocol.mjs','../bounded/hosted/protocol.mjs');
      if (role==='origin') assert.equal(input.split('./matrix/experiment.mjs').length,2);
      fs.writeFileSync(src,input.replace('./matrix/experiment.mjs','./plan.mjs')
        .replace('CONTROL_SHA256',hash(config.control)).replace('ACCESS_SHA256',hash(config.access)));
      execFileSync(process.execPath,[compiler,'--exclude-sources',src,file],
        {cwd:dir,timeout:120000,env:{PATH:process.env.PATH,HOME:process.env.HOME}});
      config.files[role]={file,sha256:sha(file)};
    }
  }
  return {identity,config};
}
module.exports={inspect,build};
