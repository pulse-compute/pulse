'use strict';
// Nearest-rank quantiles. Positive paired savings mean a faster alternative.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {native} = require('./verify.cjs');
const {sha} = require('./variants.cjs');
const stats = values => {
  const sorted = values.slice().sort((a,b)=>a-b);
  const q = p => sorted[Math.ceil(p*sorted.length)-1];
  return {p50:q(0.5), p90:q(0.9), p95:q(0.95)};
};

function summarize(builds, samples, reports) {
  const groups = new Map();
  const seeds = new Set();
  assert(reports.length);
  const metadata = JSON.parse(builds);
  assert.equal(metadata.builds.stock.sha256,metadata.cliWasm);
  assert([undefined,'public-pair'].includes(reports[0].selection));
  const paired = reports[0].selection === 'public-pair';
  const arms = paired ? ['stock','scoped'] : native;
  const cases = new Map();
  for (const [key,values] of Object.entries(JSON.parse(samples))) {
    assert.equal(values.length, 5);
    cases.set(key,values.map(v=>Buffer.byteLength(v)));
  }
  for (const k of [4,64,128]) cases.set('detail'+k,[k*1024]);
  const expected = new Map([['upload/http',[1048576]],['bytes/clock',[1048576]],['text/clock',[1048576]]]);
  for (const [key,sizes] of cases) {
    for (const mode of ['clock','http']) expected.set(key+'/'+mode,sizes);
  }
  if (paired) {
    for (const key of expected.keys()) if (key.endsWith('/clock') || key === 'upload/http') expected.delete(key);
  }
  for (const report of reports) {
    assert(!seeds.has(report.seed));
    seeds.add(report.seed);
    assert.equal(report.status,'passed');
    assert.equal(report.sdk,metadata.sdk);
    assert(report.corpus > 0);
    for (const arm of native) {
      assert.deepEqual(report.abi[arm],{distinctLengths:37,successfulCalls:67,invalidCalls:7});
    }
    assert.equal(report.builds,sha(builds));
    assert.equal(report.samples,sha(samples));
    assert.equal(report.warmup,5);
    assert(Number.isInteger(report.rounds) && report.rounds>0);
    for (const key of ['selection','node','engineHash','sdk','rounds','corpus','abi']) {
      assert.deepEqual(report[key],reports[0][key]);
    }
    const seen = new Set();
    for (const row of report.rows) {
      const {round,key,mode,index,times} = row;
      const id = key+'/'+mode;
      const tag = round+'/'+id;
      assert(!seen.has(tag) && expected.has(id));
      seen.add(tag);
      assert(Number.isInteger(round) && round >= -report.warmup && round<report.rounds);
      const sizes = expected.get(id);
      assert.equal(index,(round+report.warmup)%sizes.length);
      assert.equal(row.bytes,sizes[index]);
      const ids = arms.map(n=>mode==='clock'?n+'-probe':n);
      if (key==='bytes' && report.sdk) ids.push('web');
      assert.deepEqual(times.map(t=>t.id).sort(),ids.sort());
      for (const t of times) {
        assert(Number.isSafeInteger(t.ns) && t.ns>0 && t.responseBytes>0);
        if (t.id.endsWith('-probe')) {
          assert(Number.isSafeInteger(t.hashNs) && Number.isSafeInteger(t.guestNs));
          assert(t.hashNs>=0 && t.hashNs<=t.guestNs && t.guestNs<=t.ns);
        }
      }
      if (round<0) continue;
      if (!groups.has(id)) groups.set(id,[]);
      groups.get(id).push(Object.fromEntries(times.map(t=>[t.id.replace('-probe',''), t])));
    }
    assert.equal(seen.size,expected.size*(report.warmup+report.rounds));
  }
  const results = {};
  for (const id of expected.keys()) {
    const rows = groups.get(id);
    const metrics = results[id] = {pairs:rows.length,bytes:expected.get(id),arms:{}};
    for (const name of Object.keys(rows[0]).sort()) {
      const arm = metrics.arms[name] = {reused:rows.filter(r=>r[name].reused).length};
      for (const metric of ['ns','hashNs','guestNs']) {
        if (rows[0][name][metric] === undefined) continue;
        const saved = rows.map(r=>r.stock[metric]-r[name][metric]);
        arm[metric] = { ...stats(rows.map(r=>r[name][metric])), saved:stats(saved), wins:saved.filter(n=>n>0).length };
      }
    }
  }
  return results;
}
if (require.main === module) {
  const [builds,samples,...files] = process.argv.slice(2);
  const results = summarize(fs.readFileSync(builds),fs.readFileSync(samples),
    files.map(file=>JSON.parse(fs.readFileSync(file))));
  console.log(JSON.stringify(results,null,2));
}
module.exports = {summarize};
