'use strict';
// Read-only control-plane inspection plus bounded proof traffic. Provisioning,
// credential authorization, activation and cleanup are separate operations.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { load, hash, saveFresh, ids } = require('./bundle.cjs');
const { controls, consumer } = require('./probe.cjs');
async function run(bundleDir, keyFile, configFile, output) {
  assert(!fs.existsSync(output), 'Use a fresh receipt path');
  const bundle = load(bundleDir), config = JSON.parse(fs.readFileSync(configFile));
  const receipt = { version: 'pulse.native-composition-hosted.v1', status: 'blocked', bundleSha256: bundle.sha256,
    configSha256: hash(fs.readFileSync(configFile)), cells: [], cases: [], hostedQualified: false };
  if (!process.env.FASTLY_API_TOKEN) { receipt.reason = 'Authorized Fastly credential required'; saveFresh(output, receipt); throw Error(receipt.reason); }
  const keys = JSON.parse(fs.readFileSync(keyFile));
  try {
    assert.equal(config.version, 'pulse.native-composition-hosted-config.v1');
    assert.deepEqual(config.cells.map(c => c.id), ids);
    for (const f of ['bundle.cjs', 'probe.cjs', 'hosted.cjs']) assert.equal(hash(fs.readFileSync(path.join(__dirname, f))), bundle.receipt.harness[f]);
    const api = async route => {
      const r = await fetch('https://api.fastly.com' + route, { headers: { 'Fastly-Key': process.env.FASTLY_API_TOKEN }, redirect: 'error', signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw Error('Control-plane inspection HTTP ' + r.status); return r.json();
    };
    for (const cell of config.cells) {
      const artifact = bundle.receipt.cells.find(c => c.id === cell.id), url = new URL(cell.url);
      assert(url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash);
      assert.match(cell.serviceId, /^[A-Za-z0-9]+$/); assert(Number.isSafeInteger(cell.serviceVersion) && cell.serviceVersion > 0);
      const packageFile = path.resolve(path.dirname(configFile), cell.package.file);
      assert(packageFile.startsWith(path.dirname(path.resolve(configFile)) + path.sep));
      assert.equal(hash(fs.readFileSync(packageFile)), cell.package.archiveSha256);
      assert.equal(cell.package.wasmSha256, artifact.sha256);
      // Parse exact tar entries; do not trust only the package's sidecar metadata.
      const { readTarEntries } = require('../../../../../scripts/pack-release.cjs');
      const entries = [...readTarEntries(packageFile)].filter(([f]) => /(^|\/)bin\/main\.wasm$/.test(f));
      assert.equal(entries.length, 1); assert.equal(hash(entries[0][1]), artifact.sha256);
      assert.match(cell.package.filesHash, /^[a-f0-9]{128}$/);
      const base = '/service/' + cell.serviceId + '/version/' + cell.serviceVersion;
      const inspect = async () => {
        assert.equal((await api(base)).active, true);
        assert((await api(base + '/domain')).some(d => d.name === url.hostname));
        assert.equal((await api(base + '/package')).metadata.files_hash, cell.package.filesHash);
        const resources = await api(base + '/resource');
        for (const [name, id] of Object.entries(config.bindings)) assert(resources.some(r => r.name === name && r.resource_id === id), 'Resource binding changed');
        return { active: true, serviceId: cell.serviceId, serviceVersion: cell.serviceVersion, filesHash: cell.package.filesHash, bindings: config.bindings };
      };
      const before = await inspect();
      const response = await fetch(url.href + 'ready', { redirect: 'error', signal: AbortSignal.timeout(15000) });
      assert.equal(response.status, 200); assert.equal(await response.text(), 'composition-' + cell.id);
      receipt.status = 'running';
      if (cell.id === 'consumer') await consumer(url.href, keys, receipt.cases);
      else await controls(cell.id, url.href, keys, receipt.cases);
      const after = await inspect(); assert.deepEqual(after, before);
      receipt.cells.push({ id: cell.id, status: 'passed', wasmSha256: artifact.sha256, before, after });
    }
    assert.equal(load(bundleDir).sha256, bundle.sha256); receipt.status = 'passed'; receipt.hostedQualified = true;
  } catch { receipt.status = 'failed'; receipt.reason = 'Hosted artifact identity or request acceptance failed'; }
  finally { saveFresh(output, receipt); }
  assert.equal(receipt.status, 'passed', receipt.reason); return receipt;
}
if (require.main === module) run(...process.argv.slice(2)).catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { run };
