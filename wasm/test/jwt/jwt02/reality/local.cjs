'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const { load, hash, saveFresh } = require('./bundle.cjs');
const { controls, consumer } = require('./probe.cjs');
const { asset } = require('../../../qualification/stab03/fixture.cjs');
const pin = require('../../../qualification/terminal/engines.json').viceroy;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function port() { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r));
  const p = s.address().port; await new Promise(r => s.close(r)); return p; }
async function stop(child) {
  if (!child || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(r => child.once('close', r));
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  await Promise.race([exited, delay(1500)]);
  if (child.exitCode === null && child.signalCode === null) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} await exited; }
}
async function run(bundleDir, keyFile, binary, output) {
  assert(!fs.existsSync(output), 'Use a fresh receipt path');
  const bundle = load(bundleDir), keys = JSON.parse(fs.readFileSync(keyFile));
  for (const f of ['bundle.cjs', 'probe.cjs', 'local.cjs']) assert.equal(hash(fs.readFileSync(path.join(__dirname, f))), bundle.receipt.harness[f]);
  assert.equal(hash(fs.readFileSync(binary)), pin.binarySha256);
  assert.equal(execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(), 'viceroy ' + pin.version);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-composition-viceroy-'));
  const receipt = { version: 'pulse.native-composition-local.v1', status: 'running', bundleSha256: bundle.sha256,
    engine: { version: pin.version, sha256: pin.binarySha256 }, cells: [], cases: [], cleanup: { status: 'pending' }, hostedQualified: false };
  let child, log = '', current = '';
  try {
    for (const cell of bundle.receipt.cells) {
      current = cell.id; log = '';
      const config = path.join(tmp, cell.id + '.toml');
      fs.writeFileSync(config, `manifest_version = 3\nname = "composition-${cell.id}"\nlanguage = "other"\n[local_server.secret_stores]\napp_secrets = [{key="INGRESS_KEY",data=${JSON.stringify(keys.INGRESS_KEY)}},{key="WORKER_KEY",data=${JSON.stringify(keys.WORKER_KEY)}}]\n[local_server.config_stores.app_config]\nformat="inline-toml"\n[local_server.config_stores.app_config.contents]\nVIEW_PREFIX="qualified"\n[local_server.kv_stores]\ncommands=[]\nviews=[]\nstatic=[{key="/index.html",data=${JSON.stringify(asset)}}]\n`, { mode: 0o600 });
      const address = await port(), url = `http://127.0.0.1:${address}/`;
      const env = { ...process.env };
      for (const key of ['FASTLY_API_TOKEN', 'FASTLY_API_KEY']) delete env[key];
      child = spawn(binary, [path.join(bundle.root, cell.file), '--addr', `127.0.0.1:${address}`, '-C', config], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child.on('error', () => {});
      child.stdout.on('data', b => { log = (log + b).slice(-32768); }); child.stderr.on('data', b => { log = (log + b).slice(-32768); });
      let ready = false;
      for (let i = 0; i < 100; i++) {
        if (child.exitCode !== null || child.signalCode !== null) break;
        try { const r = await fetch(url + 'ready', { signal: AbortSignal.timeout(500) }); ready = r.status === 200 && await r.text() === 'composition-' + cell.id; } catch {}
        if (ready) break; await delay(50);
      }
      assert(ready, cell.id + ': local engine readiness failed');
      console.log('Executing real Viceroy ' + cell.id);
      if (cell.id === 'consumer') await consumer(url, keys, receipt.cases);
      else await controls(cell.id, url, keys, receipt.cases);
      await stop(child);
      receipt.cells.push({ id: cell.id, status: 'passed', wasmSha256: cell.sha256, engineStopped: true, logSha256: hash(log) });
      child = null;
    }
    assert.equal(load(bundleDir).sha256, bundle.sha256);
    receipt.status = 'passed';
  } catch (error) {
    receipt.status = 'failed'; receipt.reason = error.message;
    // Raw engine logs stay private, never in public evidence.
    fs.writeFileSync(path.join(path.dirname(keyFile), 'local-' + path.basename(output) + '.log'), log, { flag: 'wx', mode: 0o600 });
    receipt.failedCell = current; receipt.engineLogSha256 = hash(log);
  } finally {
    await stop(child); fs.rmSync(tmp, { recursive: true, force: true });
    receipt.cleanup = { status: 'passed', localEngineStopped: true, temporaryConfigsRemoved: !fs.existsSync(tmp),
      guestHandleCounts: 'unobservable through network', privateSigningKeyRetainedForHostedProof: true };
    saveFresh(output, receipt);
  }
  assert.equal(receipt.status, 'passed', receipt.reason);
  console.log(JSON.stringify({ status: receipt.status, cells: receipt.cells.length, cases: receipt.cases.length }));
  return receipt;
}
if (require.main === module) run(...process.argv.slice(2)).catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { run };
