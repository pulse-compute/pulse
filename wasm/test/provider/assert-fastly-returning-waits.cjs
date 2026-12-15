'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {once} = require('node:events');
const {setTimeout:sleep} = require('node:timers/promises');
const cli = require('../../../packages/provider-fastly/src/testing/fastly-cli.js');

module.exports = async function waits({native,options,sha256}) {
  const launcher = cli.inspectFastlyComputeLauncher({viceroyBinary:process.env.PULSE_VICEROY_BIN,required:true});
  const packageRoot = fs.mkdtempSync(path.join(os.tmpdir(),'pulse-returning-wait-'));
  const wasmFile = path.join(packageRoot,'main.wasm'), manifestFile = path.join(packageRoot,'fastly.toml');
  const budget = options.maxDurationMs;
  const gate = Promise.withResolvers();
  const reads = {trap:0, expiry:0, race:0};
  const measurements = {};
  let server, phase = 'trap', waiting;
  const origin = http.createServer((req,res)=>{
    if (req.url === '/current') {
      if (phase === 'race' && !waiting) {
        waiting = res;
        gate.resolve();
      } else res.end(phase);
      return;
    }
    if (req.url !== '/value') return res.end();
    const n = ++reads[phase];
    if (phase === 'trap' && n === 1) return res.end('test-trap');
    if (phase === 'expiry' && n === 1) return setTimeout(()=>res.end('late'),budget+250);
    if (phase === 'race' && n === 1) {
      // Only let the waiting handler look up this key once a leader owns it.
      waiting.end(phase);
      return setTimeout(()=>res.end('ready'),Math.floor(budget*0.75));
    }
    res.end('retry');
  });
  try {
    origin.listen(0,'127.0.0.1');
    await once(origin,'listening');
    fs.writeFileSync(wasmFile,native.wasm);
    fs.writeFileSync(manifestFile,cli.renderFastlyLocalConfig({name:'returning-wait',
      backends:{origin:{url:'http://127.0.0.1:'+origin.address().port,useSni:false}}}));
    server = await cli.startFastlyComputeServe({launcher,packageRoot,wasmFile,manifestFile});
    async function request(name) {
      const start = performance.now();
      const r = await cli.requestFastlyCompute(server,{path:'/page',timeoutMs:5000});
      const ms = Math.round(performance.now()-start);
      measurements[name] = {status:r.status,ms,overrunMs:Math.max(0,ms-budget)};
      return [r.status,r.body.toString()];
    }
    // A launcher-generated failure is not evidence that the guest sent a response.
    const trap = await request('trap');
    assert.equal(trap[0],500);
    assert.deepEqual(await request('afterTrap'),[200,'retry']);
    assert.deepEqual(await request('warmAfterTrap'),[200,'retry']);
    assert.equal(reads.trap,2);
    phase = 'expiry';
    assert.deepEqual(await request('expiredLeader'),[504,'Gateway Timeout']);
    assert.deepEqual(await request('afterExpiry'),[200,'retry']);
    assert.deepEqual(await request('warmAfterExpiry'),[200,'retry']);
    assert.equal(reads.expiry,2);
    phase = 'race';
    // The waiter spends part of its own budget authorizing. The later
    // leader can finish on time even if the synchronous waiter overruns.
    const waiter = request('waiter');
    const leader = async () => {
      await Promise.race([gate.promise,waiter]);
      assert(waiting);
      await sleep(Math.floor(budget*0.55));
      return request('leader');
    };
    const [late,filled] = await Promise.all([waiter,leader()]);
    assert.deepEqual(filled,[200,'ready']);
    assert.deepEqual(late,[504,'Gateway Timeout']);
    assert.deepEqual(await request('warmAfterWait'),[200,'ready']);
    assert.equal(reads.race,1);
    console.log('ok - CACHE-03B local wait and reclamation',JSON.stringify({
      engine:launcher.inspection.version,sha256,budget,reads,measurements
    }));
  } catch (error) {
    console.error('CACHE-03B incomplete local replay',JSON.stringify({reads,measurements}));
    throw error;
  } finally {
    if (server) await server.stop();
    origin.closeAllConnections();
    origin.close();
    fs.rmSync(packageRoot,{recursive:true,force:true});
  }
};
