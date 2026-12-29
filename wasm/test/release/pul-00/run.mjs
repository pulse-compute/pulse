// Run outside the checkout. Only the pack and the fixture cross the boundary.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { config, profiles } from './profiles.mjs'
import { exercise } from './exercise.mjs'

const sha = value => hash('sha256', value)
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const baseline = '47219a96b62de67e02befccf54cd8e0526d1e1b813d8f84faf9a10cb6cc6d92d'
const pack = resolve(process.argv[2] || '.')
const pin = process.argv[3] ?? baseline
const catalog = join(pack, 'pulse-release-manifest.json')
assert.equal(sha(readFileSync(catalog)), pin, 'unexpected pack manifest')
const { packages } = read(catalog)
assert.equal(packages.length, 20)
const env = { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' }

function install(dir) {
  const deps = {
    assemblyscript: '0.28.18', binaryen: '129.0.0-nightly.20260428', esbuild: '0.28.1',
    'json-as': '1.5.0', long: '5.3.2', typescript: '5.9.3', 'xjb-as': '0.1.0',
  }
  for (const p of packages) {
    assert.match(p.name, /^@pulse-compute\/[a-z0-9-]+$/)
    assert.match(p.tarball, /^[a-z0-9.-]+\.tgz$/)
    const file = join(pack, p.tarball)
    assert.equal(sha(readFileSync(file)), p.sha256)
    deps[p.name] = 'file:' + file
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'pul-00', private: true, dependencies: deps }))
  const npm = spawnSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--include=optional'],
    { cwd: dir, env, encoding: 'utf8' })
  assert.equal(npm.status, 0, npm.stderr)
  const lock = read(join(dir, 'node_modules/.package-lock.json')).packages
  for (const p of packages) {
    const key = 'node_modules/' + p.name
    assert.equal(realpathSync(join(dir, key)), join(dir, key))
    assert.equal(lock[key].version, p.version)
    assert.equal(lock[key].integrity, p.integrity)
    delete lock[key]
  }
  // Pin all non-Pulse installations including the platform-specific esbuild binary.
  const external = Object.keys(lock).sort().map(k => [k, lock[k].version, lock[k].integrity])
  assert.equal(sha(JSON.stringify(external)), 'ea5458b9ad8709bf8d82ba1fb731a60bbfe05c5b219e9de28b45c3a49af6ed28')
}

function build(dir, profile) {
  const cli = join(dir, 'node_modules/@pulse-compute/cli/bin/pulse.js')
  const cmd = spawnSync(process.execPath, ['--no-global-search-paths', cli, 'build', '--profile', profile, '--json'],
    { cwd: dir, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  if (cmd.error) throw cmd.error
  const report = JSON.parse(cmd.stdout || cmd.stderr)
  if (profile === 'excluded') {
    assert.equal(cmd.status, 3)
    assert.equal(report.error.code, 'PULSE_PROVIDER_CAPABILITY_UNSUPPORTED')
    assert.deepEqual(report.error.detail.reasonIds, [
      'fastly-conditional-kv-incomplete', 'fastly-javascript-s3-raw-headers-unavailable',
    ])
    return report.error.detail.reasonIds
  }
  assert.equal(cmd.status, 0, JSON.stringify(report.error))
  assert.equal(report.status, 'built')
  assert.equal(report.provider, profiles[profile].host)
  assert.equal(report.project.target, profiles[profile].target)
  assert.equal(report.buildMode, profile === 'js' ? 'javascript-source-package' : 'native-provider')
}

async function run(dir) {
  install(dir)
  mkdirSync(join(dir, '.pulse'))
  writeFileSync(join(dir, '.pulse/config.ts'), config)
  for (const name of ['app.ts', 'schemas.ts']) copyFileSync(join(import.meta.dirname, name), join(dir, name))
  const excluded = build(dir, 'excluded')
  const results = []
  for (const target of ['js', 'native', 'edge']) {
    build(dir, target)
    results.push(await exercise(dir, target))
    console.error(target, 'complete')
  }
  for (const result of results) {
    assert.deepEqual(result.editions.map(e => e.manifestSha256), [
      'b41106f31f920211a0a10ae7eac6a554a3085861279e1d690e7ab33af6750309',
      'd26d292cb01d5067f599e39eee83b874d9341a4d77dffefabfba3cc516bc8347',
      'ae247bd6c5d6eb5ac89c48f3e45a34f5e197f2cc61eda03df835be624b16f29f',
    ])
  }
  const artifacts = ['js/application/app.js', 'js/schema-json-codecs.cjs', 'native/canonical-native.wasm', 'edge/bin/main.wasm']
  const sources = ['app.ts', 'schemas.ts', 'profiles.mjs', 'hosts.mjs', 'exercise.mjs', 'run.mjs']
  const hashes = (root, files) => Object.fromEntries(files.map(f => [f, sha(readFileSync(join(root, f)))]))
  console.log(JSON.stringify({ status: 'complete', packSha256: pin, node: process.version,
    platform: process.platform + '-' + process.arch, sources: hashes(import.meta.dirname, sources),
    artifacts: hashes(dir, artifacts), excluded, results }, null, 2))
}

const dir = mkdtempSync(join(tmpdir(), 'pul-00-'))
try { await run(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
