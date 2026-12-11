#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { packRelease, readTarEntries } = require('../../../../scripts/pack-release.cjs');

const repo = path.resolve(__dirname, '../../../..');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const read = (file) => JSON.parse(fs.readFileSync(file));
function verify(pack, packages, cwd) {
  const files = [];
  for (const { name, tarball, sha256, version } of packages) {
    const archive = path.join(pack, tarball);
    assert.equal(hash(fs.readFileSync(archive)), sha256, name);
    const root = path.join(cwd, 'node_modules', name);
    assert.equal(fs.realpathSync(root), root, name);
    assert.equal(read(path.join(root, 'package.json')).version, version);
    for (const [entry, bytes] of readTarEntries(archive)) {
      if (!entry.startsWith('package/') || entry.endsWith('/')) continue;
      let file = path.join(root, entry.slice(8));
      if (!fs.existsSync(file) && path.basename(file) === '.gitignore')
        file = path.join(path.dirname(file), '.npmignore');
      assert(fs.realpathSync(file).startsWith(root + path.sep));
      assert.deepEqual(fs.readFileSync(file), bytes, name + '/' + entry);
      files.push([name + '/' + entry, hash(bytes)]);
    }
  }
  assert(files.length > 0);
  return { count: files.length, sha256: hash(JSON.stringify(files.sort())) };
}
function main() {
  const engine = process.argv[2] || process.env.PULSE_VICEROY_BIN;
  const reports = path.join(repo, 'wasm/.test-results');
  fs.mkdirSync(reports, {recursive:true});
  const output = process.argv[3] || path.join(fs.mkdtempSync(path.join(reports,'public-upload-')), 'receipt.json');
  assert(engine && output, 'Usage: node installed.cjs <viceroy-binary> <fresh-receipt.json>');
  assert(!fs.existsSync(output), 'Choose a new receipt path.');
  const viceroy = fs.realpathSync(engine);
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'pulse-public-upload-'));
  assert(!dir.startsWith(repo + path.sep));
  const cwd = path.join(dir, 'consumer'),
    pack = path.join(dir, 'packages');
  const env = { ...process.env };
  delete env.NODE_PATH;
  delete env.NODE_OPTIONS;
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const receipt = {
    source: git('rev-parse', 'HEAD'),
    tree: git('rev-parse', 'HEAD^{tree}'),
    consumerSha256: hash(fs.readFileSync(path.join(__dirname, 'consumer.ts')))
  };
  try {
    const { manifest } = packRelease({ repoRoot: repo, outDir: pack, fresh: true });
    receipt.packages = manifest.packages.map(({ name, version, sha256 }) => ({ name, version, sha256 }));
    fs.mkdirSync(cwd);
    fs.writeFileSync(
      path.join(cwd, 'package.json'),
      JSON.stringify({
        name: 'installed-upload-proof',
        version: '0.0.0',
        private: true,
        dependencies: Object.fromEntries(
          manifest.packages.map((p) => [p.name, 'file:' + path.join(pack, p.tarball)])
        )
      })
    );
    execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd,
      env,
      stdio: 'inherit',
      timeout: 180000
    });
    receipt.lockSha256 = hash(fs.readFileSync(path.join(cwd, 'package-lock.json')));
    receipt.installed = verify(pack, manifest.packages, cwd);
    try {
      execFileSync(process.execPath, [path.join(__dirname, 'installed-worker.cjs'), viceroy], {
        cwd,
        env,
        stdio: 'inherit',
        timeout: 240000
      });
    } finally {
      if (fs.existsSync(path.join(cwd, 'public-upload-results.json')))
        receipt.execution = read(path.join(cwd, 'public-upload-results.json'));
      assert.deepEqual(verify(pack, manifest.packages, cwd), receipt.installed);
    }
    assert.equal(receipt.execution.status, 'passed');
    receipt.status = 'passed';
  } catch (err) {
    receipt.status = 'failed';
    receipt.error = err.message;
    throw err;
  } finally {
    fs.writeFileSync(output, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main();
