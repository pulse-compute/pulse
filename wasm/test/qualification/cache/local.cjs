'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {once} = require('node:events');
const {setTimeout:sleep} = require('node:timers/promises');
const assert = require('node:assert/strict');
const cli = require('@pulse-compute/provider-fastly/testing/fastly-cli');
const {pins} = require('./routes.cjs');
const initial = 'px:tenant04a:item:audience:html:r1:v1:utf8';
const access = 'private-access-credential-04a';
const publication = key => ['edition','·',key,'·✓'];
const content = key => publication(key).join('');
function timing(samples) {
  const sorted = samples.toSorted((a,b)=>a-b);
  const p = q=>Number(sorted[Math.ceil(q*sorted.length)-1].toFixed(2));
  return {n:samples.length,p50Ms:p(.5),p95Ms:p(.95)};
}
async function exercise(id,file,launcher,privateValues) {
  const cached = !!pins[id], cases = [], cold = [], warm = [];
  let key = initial, count, options, server, started;
  const tmp = fs.mkdtempSync(path.resolve('local-'));
  const origin = http.createServer((req,res)=>{
    // A local launcher may probe the root before the first application call.
    if (req.url==='/') return res.end();
    const route = req.url.slice(1);
    if (route==='current' || route==='verify') {
      count[route]++;
      const token = req.headers['x-access'];
      const denied = token!==access && token!==access+'-wait' ||
        options.deny || (route==='verify' && (options.revoke || token===access+'-wait'));
      res.statusCode = denied ? 403 : 200;
      if (!denied) res.setHeader('x-winner',route==='verify' && options.changed ? key+'x' : key);
      return res.end();
    }
    if (!['a','b','c','d','value'].includes(route)) {
      count.unexpected++;
      res.statusCode=404;
      return res.end();
    }
    count.content++;
    const bytes = route==='value' ? content(key) : publication(key)['abcd'.indexOf(route)];
    const send = () => res.end(options.corrupt ? 'broken' : bytes);
    if (options.leader) {
      started.resolve();
      options.release.promise.then(send);
    } else if (options.delay) setTimeout(send,options.delay);
    else send();
  });
  async function request(status,waiter=false) {
    const t = performance.now();
    const r = await cli.requestFastlyCompute(server,{path:'/'+id,headers:{'x-access':access+(waiter?'-wait':'')},timeoutMs:4000});
    const ms = performance.now()-t;
    assert.equal(r.status,status,id+' unexpected HTTP status '+r.status);
    const expected = status===200 ? content(key) : {403:'denied',409:'changed',502:'invalid'}[status];
    assert(r.body.equals(Buffer.from(expected)),id+' unexpected response bytes');
    return ms;
  }
  function begin(opts) {
    options=opts;
    count={current:0,verify:0,content:0,unexpected:0};
    privateValues.add(key);
    privateValues.add(content(key));
  }
  async function sample(phase,reads,opts={}) {
    begin(opts);
    const n = opts.n || 1, status = opts.status || 200;
    const samples = await Promise.all(Array.from({length:n},()=>request(status)));
    assert.equal(count.current,n);
    assert.equal(count.verify,opts.deny || opts.corrupt ? 0 : n);
    assert.equal(count.unexpected,0);
    if (reads!==null) assert.equal(count.content,reads,id+' '+phase+' content count');
    else assert(count.content>=1 && count.content<=n);
    cases.push({phase,status,...count,...timing(samples)});
    return samples;
  }
  try {
    origin.listen(0,'127.0.0.1');
    await once(origin,'listening');
    const url = 'http://127.0.0.1:'+origin.address().port;
    privateValues.add(url);
    const manifestFile = path.join(tmp,'fastly.toml');
    fs.writeFileSync(manifestFile,cli.renderFastlyLocalConfig({name:'returning-proof',backends:{origin:{url,useSni:false}}}));
    server = await cli.startFastlyComputeServe({launcher,packageRoot:tmp,manifestFile,wasmFile:file});
    const reads = id==='live'?4:1;
    await sample('first',reads);
    await sample('repeat',cached?0:12*reads,{n:12});
    if (!cached) await sample('delayed',12*reads,{n:12,delay:75});
    await sample('denied',0,{deny:true,status:403});
    await sample('restored',cached?0:reads);
    key = initial.replace(':r1:',':r2:');
    await sample('published',reads);
    await sample('new-revision',cached?0:reads);
    key = initial;
    await sample('rollback',cached?0:reads);
    if (cached) {
      for (let i=0;i<8;i++) {
        const fields = initial.split(':');
        fields[i]+='x';
        key = fields.join(':');
        await sample('dimension-'+i,1);
        await sample('reuse-'+i,0);
      }
      key = initial+'reject';
      await sample('corrupt',1,{corrupt:true,status:502});
      await sample('revoked-before-fill',1,{revoke:true,status:403});
      await sample('superseded-before-fill',1,{changed:true,status:409});
      await sample('recovered',1);
      await sample('superseded-hit',0,{changed:true,status:409});
      await sample('revoked-hit',0,{revoke:true,status:403});
      if (id==='transaction') {
        key = initial+'wait';
        started = Promise.withResolvers();
        const release = Promise.withResolvers();
        begin({leader:true,release});
        const leader = request(200);
        // Keep the leader at the origin until the follower passes policy.
        async function follow() {
          await Promise.race([started.promise,leader]);
          const pending = request(403,true);
          const unblock = async () => {
            try {
              for (let i=0; count.current<2 && i<50; i++) await sleep(5);
              assert.equal(count.current,2);
              await sleep(60);
            } finally { release.resolve(); }
          };
          await Promise.all([pending,unblock()]);
        }
        await Promise.all([leader,follow()]);
        assert.deepEqual(count,{current:2,verify:2,content:1,unexpected:0});
        cases.push({phase:'revoked-follower',statuses:[200,403],...count});
        await sample('after-revocation',0);
      }
      key = initial+'ttl';
      await sample('seed-expiry',1);
      await sample('before-expiry',0);
      await sleep(2200);
      await sample('expired',1);
      await sample('after-expiry',0);
      for (let i=0;i<10;i++) {
        key = initial+'burst'+i;
        cold.push(...await sample('cold-'+i,null,{n:12,delay:75}));
        warm.push(...await sample('warm-'+i,0,{n:12}));
      }
    }
  } finally {
    if (server) await server.stop();
    origin.closeAllConnections();
    await new Promise(resolve=>origin.close(resolve));
    fs.rmSync(tmp,{recursive:true,force:true});
  }
  assert(server.child.exitCode!==null || server.child.signalCode!==null);
  const bursts = cases.filter(c=>c.phase.startsWith('cold-'));
  const total = field => bursts.reduce((n,c)=>n+c[field],0);
  return {id,cases,cleanup:{serverStopped:true,originClosed:!origin.listening,removed:!fs.existsSync(tmp)},
    ...(cached?{cold:{...timing(cold),current:total('current'),verify:total('verify'),content:total('content'),
      contentByBurst:bursts.map(c=>c.content)},warm:timing(warm)}:{})};
}

async function local(out,privateValues) {
  const launcher = cli.inspectFastlyComputeLauncher({viceroyBinary:process.env.PULSE_VICEROY_BIN,required:true});
  privateValues.add(access);
  const results = [];
  for (const id of ['live','prepared','simple','transaction'])
    results.push(await exercise(id,path.join(out,id+'.wasm'),launcher,privateValues));
  return results;
}
module.exports = {local,access,initial,content,exercise};
