'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const {prepare} = require('../terminal/prepare.cjs');
const {hash,load} = require('../terminal/bundle.cjs');
const {candidateIdentity} = require('../../../../scripts/release-feature-acceptance.cjs');
const {readTarEntries} = require('../../../../scripts/pack-release.cjs');
const {verifyClosure} = require('../../release/assert-request-deadline-packages.cjs');
const {createReadOnlyRegistry,catalogFromTarballs} = require('../../release/read-only-npm-registry.cjs');
const root = path.resolve(__dirname,'../../../..');

function stageSimple(source, dir) {
  const simple = path.join(dir,'simple');
  require('./simple.cjs')(source,simple);
  return [source,simple];
}

async function install(terminal, output, consumer, {
  timeout = 300000, stage = stageSimple, files = ['worker.cjs','routes.cjs','local.cjs','cleanup.cjs']
} = {}) {
  const pack = path.join(terminal,'packages');
  const manifest = require(path.join(pack,'pulse-release-manifest.json'));
  const deps = Object.fromEntries(manifest.packages.map(p=>[p.name,p.version]));
  const registry = createReadOnlyRegistry(catalogFromTarballs(manifest.packages.map(p=>path.join(pack,p.tarball))));
  const env = {...process.env, npm_config_ignore_scripts:'true'};
  for (const key of ['NODE_PATH','NODE_OPTIONS','npm_config_registry','NPM_CONFIG_REGISTRY']) delete env[key];
  const run = (command,args,cwd=consumer) => exec(command,args,{cwd,env,timeout,maxBuffer:16*1024*1024});
  const fixture = path.resolve(__dirname,'../../fixtures/returning-cache');
  const staging = path.join(consumer,'fixtures');
  fs.mkdirSync(staging);
  const fixtures = [];
  for (const dir of stage(fixture,staging)) {
    const [pkg] = JSON.parse((await run('npm',['pack','--json','--ignore-scripts','--pack-destination',output],dir)).stdout);
    const file = path.join(output,pkg.filename);
    deps[pkg.name] = 'file:'+file;
    fixtures.push({name:pkg.name,version:pkg.version,file:pkg.filename,sha256:hash(fs.readFileSync(file))});
  }
  fs.rmSync(staging,{recursive:true});
  fs.writeFileSync(path.join(consumer,'package.json'),JSON.stringify({private:true,dependencies:deps}));
  await new Promise(resolve=>registry.server.listen(0,'127.0.0.1',resolve));
  try {
    fs.writeFileSync(path.join(consumer,'.npmrc'),`registry=https://registry.npmjs.org/
@pulse-compute:registry=http://127.0.0.1:${registry.server.address().port}/
replace-registry-host=never
`);
    await run('npm',['install','--ignore-scripts','--no-audit','--no-fund']);
    assert.equal(registry.requests.missing+registry.requests.rejected,0);
  } finally { await new Promise(resolve=>registry.server.close(resolve)); }
  const verify = () => {
    verifyClosure(consumer,pack,manifest);
    for (const pkg of fixtures) {
      const dir = path.join(consumer,'node_modules',pkg.name);
      const files = [];
      const tar = path.join(output,pkg.file);
      assert.equal(hash(fs.readFileSync(tar)),pkg.sha256);
      for (const [file,bytes] of readTarEntries(tar)) {
        const relative = file.replace(/^package\//,'');
        files.push(relative);
        const target = path.join(dir,relative);
        assert(target.startsWith(dir+path.sep) && fs.realpathSync(target)===target);
        assert.deepEqual(fs.readFileSync(target),bytes);
      }
      const actual = fs.readdirSync(dir,{recursive:true}).filter(f=>!fs.lstatSync(path.join(dir,f)).isDirectory());
      assert.deepEqual(actual.sort(),files.sort());
    }
  };
  verify();
  for (const file of ['signatures.cjs', ...files])
    fs.copyFileSync(path.join(__dirname,file),path.join(consumer,path.basename(file)));
  const {stdout} = await run(process.execPath,['--experimental-wasm-type-reflection','worker.cjs',output]);
  verify();
  return {fixtures,...JSON.parse(stdout)};
}

async function main(output) {
  assert.equal(process.argv.length,3,'Usage: prepare.cjs FRESH_OUTSIDE_CHECKOUT_DIRECTORY');
  output = path.resolve(output);
  assert(!fs.existsSync(output));
  const parent = fs.realpathSync(path.dirname(output));
  assert(parent!==root && !parent.startsWith(root+path.sep));
  fs.mkdirSync(output);
  const terminal = path.join(output,'terminal');
  await prepare(terminal);
  const {data,sha256:terminalSha256} = load(terminal);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'pulse-cache-consumer-'));
  let result;
  try {
    assert(!fs.realpathSync(tmp).startsWith(root+path.sep));
    result = await install(terminal,output,tmp);
    assert.deepEqual(candidateIdentity(root),data.candidate);
    assert.equal(load(terminal).sha256,terminalSha256);
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
  const receipt = {version:'pulse.cache-installed.v1',status:'passed',candidate:data.candidate,
    node:process.version,terminalSha256,packages:data.packages,consumerRemoved:!fs.existsSync(tmp),...result};
  fs.writeFileSync(path.join(output,'receipt.json'),JSON.stringify(receipt,null,2)+'\n');
  const sha256 = hash(fs.readFileSync(path.join(output,'receipt.json')));
  require('./verify.cjs')(output,sha256);
  console.log(JSON.stringify({status:'passed',sha256}));
}
if (require.main===module) main(process.argv[2]).catch(e=>{console.error(e.message); process.exitCode=1;});
module.exports = {install};
