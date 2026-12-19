'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { hash, saveFresh, load } = require('./bundle.cjs');
const root = path.resolve(__dirname, '../../../../..');
const { packRelease } = require('../../../../../scripts/pack-release.cjs');
const { candidateIdentity } = require('../../../../../scripts/release-feature-acceptance.cjs');
const { verifyClosure } = require('../../../release/assert-request-deadline-packages.cjs');
const { catalogFromTarballs, createReadOnlyRegistry } = require('../../../release/read-only-npm-registry.cjs');
async function prepare(output, privateDir) {
  output = path.resolve(output); privateDir = path.resolve(privateDir);
  assert(!output.startsWith(root + path.sep) && output !== root);
  assert(!privateDir.startsWith(output + path.sep) && !privateDir.startsWith(root + path.sep));
  fs.mkdirSync(output, { recursive: true }); assert.equal(fs.readdirSync(output).length, 0);
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateValues = { privateKey: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }),
    INGRESS_KEY: crypto.randomBytes(32).toString('hex'), WORKER_KEY: crypto.randomBytes(32).toString('hex') };
  fs.writeFileSync(path.join(privateDir, 'proof.json'), JSON.stringify(privateValues), { flag: 'wx', mode: 0o600 });
  saveFresh(path.join(output, 'public-key.json'), { ...pair.publicKey.export({ format: 'jwk' }), kid: 'fixture' });
  const candidate = candidateIdentity(root), pack = path.join(output, 'packages');
  const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-composition-consumer-'));
  const env = { ...process.env, npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_fund: 'false' };
  for (const key of ['NODE_PATH', 'NODE_OPTIONS', 'PULSE_PROFILE', 'FASTLY_API_TOKEN', 'FASTLY_API_KEY', 'npm_config_registry', 'NPM_CONFIG_REGISTRY']) delete env[key];
  let registry;
  try {
    const { manifest } = packRelease({ repoRoot: root, outDir: pack });
    fs.writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'native-composition-proof', private: true,
      dependencies: Object.fromEntries(manifest.packages.map(p => [p.name, p.version])) }));
    registry = createReadOnlyRegistry(catalogFromTarballs(manifest.packages.map(p => path.join(pack, p.tarball))));
    await new Promise(resolve => registry.server.listen(0, '127.0.0.1', resolve));
    fs.writeFileSync(path.join(consumer, '.npmrc'), `registry=https://registry.npmjs.org/\n@pulse-compute:registry=http://127.0.0.1:${registry.server.address().port}/\nreplace-registry-host=never\n`);
    const run = (cmd, args) => promisify(execFile)(cmd, args, { cwd: consumer, env, timeout: 300000, maxBuffer: 16 * 1024 * 1024 });
    await run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund']);
    assert.equal(registry.requests.missing, 0); assert.equal(registry.requests.rejected, 0);
    verifyClosure(consumer, pack, manifest);
    for (const file of ['build.cjs', 'bundle.cjs']) fs.copyFileSync(path.join(__dirname, file), path.join(consumer, file));
    fs.copyFileSync(path.join(__dirname, '../../../qualification/stab03/fixture.cjs'), path.join(consumer, 'consumer-fixture.cjs'));
    const result = await run(process.execPath, ['build.cjs', output, path.join(output, 'public-key.json')]);
    fs.writeFileSync(path.join(output, 'build.log'), result.stdout + result.stderr);
    verifyClosure(consumer, pack, manifest); assert.deepEqual(candidateIdentity(root), candidate);
    const built = JSON.parse(fs.readFileSync(path.join(output, 'build.json')));
    const sensitive = [...Object.values(privateValues), pair.privateKey.export({ format: 'jwk' }).d];
    for (const artifact of built.artifacts) {
      const bytes = fs.readFileSync(path.join(output, artifact.file));
      for (const value of sensitive) assert(!bytes.includes(Buffer.from(value)), 'Private fixture value in retained artifact');
    }
    const harness = ['prepare.cjs', 'build.cjs', 'bundle.cjs', 'probe.cjs', 'local.cjs', 'hosted.cjs', 'package.py', 'control.py'];
    saveFresh(path.join(output, 'installed.json'), { version: 'pulse.native-composition-reality.v1', status: 'built', candidate,
      packageClosureVerified: true, outsideCheckout: true, publicKeySha256: hash(fs.readFileSync(path.join(output, 'public-key.json'))),
      harness: Object.fromEntries(harness.map(f => [f, hash(fs.readFileSync(path.join(__dirname, f)))])),
      fixtureSha256: hash(fs.readFileSync(path.join(__dirname, '../../../qualification/stab03/fixture.cjs'))), ...built,
      packages: manifest.packages.map(p => ({ name: p.name, version: p.version, file: 'packages/' + p.tarball, sha256: p.sha256 })) });
    load(output); console.log(JSON.stringify({ status: 'built', cells: built.cells.length }));
  } catch (error) {
    saveFresh(path.join(output, 'failed-build.json'), { status: 'failed', candidate, reason: 'Package preparation or installed build failed',
      diagnostic: String(error.message).slice(0, 2000) });
    throw error;
  } finally {
    if (registry) await new Promise(resolve => registry.server.close(resolve));
    fs.rmSync(consumer, { recursive: true, force: true });
  }
}
if (require.main === module) prepare(...process.argv.slice(2)).catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { prepare };
