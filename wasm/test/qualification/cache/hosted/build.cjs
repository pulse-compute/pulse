'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomBytes,createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const verify = require('../verify.cjs');
const digest = '9451c9d263002846433b3160ad32fcf67ebc1eff456f00537951b1d0b62096e0';
const hash = bytes=>createHash('sha256').update(bytes).digest('hex');
const root = path.resolve(__dirname,'../../../../..');
const sha = file=>hash(fs.readFileSync(file));

function build(bundle,temp) {
  const receipt = verify(bundle,digest);
  const access = randomBytes(24).toString('hex'), control = randomBytes(24).toString('hex');
  const compiler = path.join(root,'packages/provider-fastly/node_modules/@fastly/js-compute/dist/cli/js-compute-runtime-cli.js');
  const files = {};
  for (const role of ['origin','driver']) {
    const source=path.join(temp,role+'.js');
    const file=path.join(temp,role+'.wasm');
    fs.writeFileSync(source,fs.readFileSync(path.join(__dirname,role+'.js'),'utf8')
      .replace('CONTROL_SHA256',hash(control)).replace('ACCESS_SHA256',hash(access)));
    execFileSync(process.execPath,[compiler,'--exclude-sources',source,file],
      {cwd:temp,timeout:120000,stdio:'pipe',env:{PATH:process.env.PATH,HOME:process.env.HOME}});
    files[role]={file,sha256:sha(file)};
  }
  for (const {id,file,sha256} of receipt.artifacts) {
    if (['live','prepared','simple','transaction'].includes(id)) files[id]={file:path.resolve(bundle,file),sha256};
  }
  return {files,access,control,source:receipt.candidate.sourceRevision,digest};
}
module.exports = {build,sha,hash,root,digest};
