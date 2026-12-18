'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const cli = require('../../../packages/provider-fastly/src/testing/fastly-cli.js');

// Use a real local cache, with an origin barrier so the leader cannot finish
// before both followers have entered their handlers. No timed request spacing.
module.exports = async function competition(native) {
  const launcher = cli.inspectFastlyComputeLauncher({viceroyBinary:process.env.PULSE_VICEROY_BIN,required:true});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'pulse-returning-race-'));
  const wasmFile = path.join(dir,'main.wasm'), manifestFile = path.join(dir,'fastly.toml');
  let server, reads = 0, joined = 0, leader;
  const origin = http.createServer((req,res) => {
    if (req.url === '/join') {
      res.end('ok');
      if (++joined === 2 && leader) leader.end('ready');
      return;
    }
    if (req.url !== '/value') return res.end();
    reads++;
    if (reads === 1) return req.socket.destroy();
    if (reads === 2) {
      leader = res;
      // Fail closed if a follower never arrives.
      res.setTimeout(3000,()=>res.destroy());
      return;
    }
    res.end('unexpected');
  });
  try {
    origin.listen(0,'127.0.0.1');
    await once(origin,'listening');
    fs.writeFileSync(wasmFile,native.wasm);
    fs.writeFileSync(manifestFile,cli.renderFastlyLocalConfig({name:'ownership-proof',
      backends:{origin:{url:'http://127.0.0.1:'+origin.address().port,useSni:false}}}));
    server = await cli.startFastlyComputeServe({launcher,packageRoot:dir,wasmFile,manifestFile});
    const request = async route => {
      const r = await cli.requestFastlyCompute(server,{path:route,timeoutMs:5000});
      return [r.status,r.body.toString()];
    };
    assert.deepEqual(await request('/cancel'),[200,'cancelled:claim:claim']);
    assert.deepEqual(await request('/page'),[502,'Bad Gateway']);
    assert.equal(reads,1);
    // Wait for the retry to reach the origin before starting followers.
    const started = once(origin,'request',{signal:AbortSignal.timeout(3000)});
    const pending = request('/page');
    await Promise.race([started,pending]);
    assert(leader);
    const responses = await Promise.all([pending,request('/follow'),request('/follow')]);
    assert.deepEqual(responses,[[200,'filled:ready'],[200,'hit:ready'],[200,'hit:ready']]);
    assert.deepEqual(await request('/page'),[200,'hit:ready']);
    assert.equal(joined,2);
    assert.equal(reads,2);
    console.log('ok - CACHE-03A local',launcher.kind,launcher.inspection.version,
      'failed leader, one retry fill, two followers and warm hit',createHash('sha256').update(native.wasm).digest('hex'));
  } finally {
    if (server) await server.stop();
    origin.closeAllConnections();
    origin.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
};
