'use strict';
// Local only. Start a separate listener per module and sample one request at a time.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const {native, verify} = require('./verify.cjs');
const {sha} = require('./variants.cjs');
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
const MiB = 1048576;
const large = 'a'.repeat(MiB);

function permutation(seed) {
  let state = seed;
  return inputs => {
    const out = inputs.slice();
    for (let i=out.length-1; i>0; --i) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      const j = Math.floor((state / 4294967296) * (i+1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
}

function textCase(value, prepared) {
  const text = prepared ? large : value;
  return {body:Buffer.from(JSON.stringify({text:value})),
    expected:{status:'ok',sha256:sha(text),byteLength:Buffer.byteLength(text)}};
}

function cases(samples) {
  const matrix = [];
  for (const [key, values] of Object.entries(samples)) {
    assert(/^[a-zA-Z][a-zA-Z0-9]*$/.test(key) && Array.isArray(values) && values.length === 5);
    assert(values.every(v=>typeof v === 'string' && !['bytes','text'].includes(v) && Buffer.byteLength(v)<4096));
    matrix.push([key,values.map(v=>textCase(v))]);
  }
  for (const k of [4,64,128]) {
    const prefix = '{"id":"fixture","detail":"café ';
    const body = prefix + 'x'.repeat(k*1024-Buffer.byteLength(prefix)-2) + '"}';
    matrix.push(['detail'+k,[textCase(body)]]);
  }
  const tasks = [];
  for (const [key, bodies] of matrix) {
    tasks.push({key, bodies, mode:'http'}, {key, bodies, mode:'clock'});
  }
  tasks.push({key:'upload', bodies:[textCase(large)], mode:'http'});
  for (const key of ['bytes','text']) tasks.push({key,bodies:[textCase(key,true)],mode:'clock'});
  assert.equal(new Set(tasks.map(t=>t.key+'/'+t.mode)).size,tasks.length);
  return tasks;
}

async function start(root, id, cli, launcher) {
  const packageRoot = path.join(root,'serve-'+id);
  fs.mkdirSync(packageRoot,{recursive:true});
  const manifestFile = path.join(packageRoot,'fastly.toml');
  fs.writeFileSync(manifestFile,cli.renderFastlyLocalConfig({name:'digest-reader'}));
  const service = await cli.startFastlyComputeServe({launcher,packageRoot,manifestFile,
    wasmFile:path.join(root,id+'.wasm')});
  const target = new URL('/digest',service.baseUrl);
  assert.equal(target.hostname,'127.0.0.1');
  const agent = new http.Agent({keepAlive:true,maxSockets:1});
  return {
    close:async()=>{agent.destroy(); await service.stop();},
    request(body) {
      const options = {agent, method:'POST',headers:{'content-type':'application/json','content-length':body.length},
        signal:AbortSignal.timeout(10000)};
      return new Promise((resolve,reject)=>{
        const begin = process.hrtime.bigint();
        const request = http.request(target, options, res=>{
          const chunks = [];
          res.on('error',reject);
          res.on('data',chunk=>chunks.push(chunk));
          res.on('end',()=>resolve({ns:Number(process.hrtime.bigint()-begin), status:res.statusCode,
            payload:Buffer.concat(chunks),reused:request.reusedSocket}));
        });
        request.on('error',reject);
        request.end(body);
      });
    }
  };
}

async function sample(services,id,input) {
  const {payload,ns,status,reused} = await services[id].request(input.body);
  assert.equal(status,200,id+' HTTP status');
  const result = JSON.parse(payload.toString());
  const timing = {id, ns, reused, responseBytes:payload.length};
  if (id.endsWith('-probe')) {
    const fields = result.sha256.split(',');
    assert.equal(fields.length,3);
    result.sha256 = fields[0];
    timing.hashNs = Number(fields[1]);
    timing.guestNs = Number(fields[2]);
    assert(Number.isSafeInteger(timing.hashNs) && Number.isSafeInteger(timing.guestNs));
    assert(timing.hashNs >= 0 && timing.hashNs <= timing.guestNs && timing.guestNs <= ns);
  }
  assert.deepEqual(result,input.expected,id+' output');
  return timing;
}

async function run(root, sampleFile, file, seed, rounds, modeName='matrix') {
  assert(['matrix','public-pair'].includes(modeName));
  const paired = modeName === 'public-pair';
  const arms = paired ? ['stock','scoped'] : native;
  assert(Number.isSafeInteger(seed) && seed > 0 && seed <= 0xffffffff);
  assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 100);
  const binary = process.env.PULSE_VICEROY_BIN;
  assert(binary && path.isAbsolute(binary),'Set PULSE_VICEROY_BIN to an absolute path');
  const provider = path.join(root,'node_modules/@pulse-compute/provider-fastly/src/testing/fastly-cli.js');
  const cli = require(provider);
  const launcher = cli.inspectFastlyComputeLauncher({viceroyBinary:binary,required:true});
  const info = read(path.join(root,'builds.json'));
  const services = {};
  const shuffle = permutation(seed);
  const tasks = cases(read(sampleFile)).filter(t=>!paired || (t.mode==='http' && t.key!=='upload'));
  const corpus = read(path.join(root,'node_modules/@pulse-compute/crypto/conformance/digest-text.json'));
  const report = {status:'incomplete',seed,rounds,warmup:5, node:process.version, sdk:info.sdk,
    viceroy:require('node:child_process').execFileSync(binary,['--version'],{encoding:'utf8'}).trim(),
    engineHash:sha(fs.readFileSync(binary)), samples:sha(fs.readFileSync(sampleFile)),
    builds:sha(fs.readFileSync(path.join(root,'builds.json'))), abi:verify(root), corpus:corpus.vectors.length, rows:[]};
  if (paired) report.selection = modeName;
  const save = () => fs.writeFileSync(file,JSON.stringify(report)+'\n');
  fs.writeFileSync(file,'',{flag:'wx'});
  try {
    for (const id of shuffle(paired ? arms : Object.keys(info.builds))) services[id] = await start(root,id,cli,launcher);
    for (const {text,sha256,byteLength} of corpus.vectors) {
      const test = textCase(text);
      assert.deepEqual(test.expected,{status:'ok',sha256,byteLength});
      for (const id of arms) await sample(services,id,test);
    }
    for (let round=-report.warmup; round<rounds; ++round) {
      for (const {key,mode,bodies} of shuffle(tasks)) {
        const index = (round+report.warmup) % bodies.length;
        const input = bodies[index];
        const ids = mode === 'clock' ? arms.map(n=>n+'-probe') : arms.slice();
        if (key === 'bytes' && services.web) ids.push('web');
        const row = {round,key,mode,index,bytes:input.expected.byteLength,requestBytes:input.body.length,times:[]};
        report.rows.push(row);
        for (const id of shuffle(ids)) row.times.push(await sample(services,id,input));
      }
      if (round % 5 === 0 || round === -1) { save(); console.log('completed round',round); }
    }
  } finally {
    try { save(); } finally { await Promise.all(Object.values(services).map(s=>s.close())); }
  }
  report.status = 'passed';
  save();
}
if (require.main === module) {
  const [root,samples,file,seed,rounds,selection] = process.argv.slice(2);
  run(path.resolve(root),samples,file,Number(seed),Number(rounds),selection).catch(err=>{
    console.error(err); process.exitCode=1;
  });
}
module.exports = {run};
