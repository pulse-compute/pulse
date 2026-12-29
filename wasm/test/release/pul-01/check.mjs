// PUL-01 development evidence. Use the pinned working pack, never a registry RC.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'

const here = import.meta.dirname
const limit = 2 ** 21
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const digest = file => hash('sha256', readFileSync(file))
const env = { ...process.env, NODE_OPTIONS: '', NODE_PATH: '' }

function install(root, input) {
  const cwd = join(root, 'consumer')
  const pack = join(root, 'pack')
  mkdirSync(cwd)
  mkdirSync(pack)
  const manifest = join(input, 'pack/pulse-release-manifest.json')
  const packSha256 = digest(manifest)
  assert.equal(packSha256, '47219a96b62de67e02befccf54cd8e0526d1e1b813d8f84faf9a10cb6cc6d92d')
  const { packages, sourceCatalog } = json(manifest)
  const catalog = resolve(here, '../../../../release/pulse-release-manifest.json')
  assert.equal(digest(catalog), sourceCatalog.sha256, 'review changed catalog before reusing this freeze')
  for (const file of ['package.json', 'package-lock.json']) {
    copyFileSync(join(input, 'consumer', file), join(cwd, file))
  }
  assert.equal(digest(join(cwd, 'package.json')), '0847a0b1f42c92cd61493298c1b61e1a11ed438d31e19b105324c3b33b6afa6f')
  const lock = join(cwd, 'package-lock.json')
  assert.equal(digest(lock), 'dc62fb484bb2155099369ee77c3afea89ee3c3c39d6365f33c418f1d9ae3ba00')
  for (const pkg of packages) {
    const file = join(pack, pkg.tarball)
    copyFileSync(join(input, 'pack', pkg.tarball), file)
    assert.equal(digest(file), pkg.sha256, pkg.name)
  }
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, env })
  const load = createRequire(join(cwd, 'package.json'))
  const installed = json(join(cwd, 'node_modules/.package-lock.json')).packages
  const declared = json(catalog).packages
  assert.deepEqual(packages.map(p => p.name).sort(), declared.map(p => p.name).sort())
  const tiers = {}
  let imports = 0
  for (const pkg of declared) {
    const entry = packages.find(p => p.name === pkg.name)
    assert.equal(entry.supportTier, pkg.tier)
    tiers[pkg.tier] = (tiers[pkg.tier] ?? 0) + 1
    assert.deepEqual(entry.entryPoints, pkg.entryPoints)
    assert.equal(installed['node_modules/' + pkg.name].integrity, entry.integrity)
    const dir = join(cwd, 'node_modules', pkg.name)
    const info = json(join(dir, 'package.json'))
    assert.equal(info.name, pkg.name)
    assert.equal(info.version, pkg.version)
    for (const specifier of pkg.entryPoints) {
      if (!specifier.startsWith('@pulse-compute/')) continue
      assert.ok(realpathSync(load.resolve(specifier)).startsWith(dir + sep), specifier)
      imports++
    }
  }
  assert.deepEqual(tiers, { 'canonical-application': 3, 'supported-extension': 8, implementation: 9 })
  assert.equal(imports, 33)
  assert.ok(!installed['node_modules/@pulse-compute/fastly-cache'])
  return { cwd, load, identity: { packSha256, catalogSha256: sourceCatalog.sha256, tiers, imports } }
}

function build(cwd, profile) {
  const report = JSON.parse(execFileSync(process.execPath, ['--no-global-search-paths',
    'node_modules/@pulse-compute/cli/bin/pulse.js', 'build', '--profile', profile, '--json'], { cwd, env }))
  assert.equal(report.status, 'built')
  assert.equal(report.provider, 'node')
  const target = profile === 'js' ? 'javascript' : 'native'
  assert.equal(report.project.target, target)
  assert.equal(report.buildMode, profile === 'js' ? 'javascript-source-package' : 'native-provider')
  return target
}

function post(address, payload, chunked) {
  const headers = chunked ? { 'transfer-encoding': 'chunked' } : { 'content-length': payload.length }
  return new Promise((done, fail) => {
    const req = request({ ...address, method: 'POST', path: '/echo', headers, agent: false,
      signal: AbortSignal.timeout(15000) }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.once('error', fail)
      res.once('end', () => done({ status: res.statusCode, body: Buffer.concat(chunks) }))
    })
    req.once('error', fail)
    // Split the final multibyte character across writes on the legal input.
    req.write(payload.subarray(0, -1))
    req.end(payload.subarray(-1))
  })
}

async function verifyHttp(load, buildDir, target, exact, oversized) {
  const { createNodeLauncher } = load('@pulse-compute/provider-node/server')
  const server = createNodeLauncher({ target, buildDir, port: 0, host: '127.0.0.1', maxRequestBodyBytes: limit })
  const results = {}
  try {
    const { address } = await server.start()
    for (const chunked of [false, true]) {
      const statuses = []
      for (const input of [exact, oversized, Buffer.from('recovered')]) {
        const reply = await post(address, input, chunked)
        const overflow = input.length > limit
        assert.equal(reply.status, overflow ? 413 : 200)
        assert.ok(reply.body.equals(overflow ? Buffer.from('Payload Too Large') : input))
        statuses.push(reply.status)
      }
      results[chunked ? 'chunked' : 'fixed'] = statuses
    }
  } finally {
    assert.deepEqual(await server.close(), { forced: false, abortedRequests: 0, pendingEffects: 0, pendingCleanup: 0 })
  }
  return results
}

// Same generated application without the production HTTP adapter, as in PUL-00.
async function verifyDirect(load, exact, oversized) {
  const { executeNodeJavascriptApplication } = load('@pulse-compute/provider-node/javascript/runtime-host')
  const app = load('./js/index.cjs')
  const rejected = []
  const run = body => executeNodeJavascriptApplication(app, new Request('http://fixture.test/echo', {
    method: 'POST', body,
  }), {
    strict: true, maxStructuredBodyBytes: limit,
    onEffectObservation(e) {
      if (e.status === 'rejected') rejected.push([e.effect.kind, e.error.code])
    },
  })
  const ok = await run(exact)
  assert.equal(ok.status, 200)
  assert.ok(Buffer.from(await ok.arrayBuffer()).equals(exact))
  const refused = await run(oversized)
  assert.equal(refused.status, 500)
  assert.equal(await refused.text(), 'Internal Server Error')
  assert.deepEqual(rejected, [['request.body.text', 'PULSE_BODY_TOO_LARGE']])
  return { status: refused.status, rejected }
}

async function check(root, input) {
  const { cwd, load, identity } = install(root, input)
  mkdirSync(join(cwd, '.pulse'))
  copyFileSync(join(here, 'app.ts'), join(cwd, 'app.ts'))
  copyFileSync(join(here, 'config.ts'), join(cwd, '.pulse/config.ts'))
  const exact = Buffer.from('a'.repeat(limit - 2) + 'é')
  const oversized = Buffer.concat([exact, Buffer.from('x')])
  assert.equal(exact.length, limit)
  assert.equal(oversized.length, limit + 1)
  const http = {}
  for (const profile of ['js', 'native']) {
    const target = build(cwd, profile)
    http[target] = await verifyHttp(load, join(cwd, profile), target, exact, oversized)
  }
  const direct = await verifyDirect(load, exact, oversized)
  const artifacts = {}
  for (const path of ['js/application/app.js', 'native/canonical-native.wasm']) artifacts[path] = digest(join(cwd, path))
  return { status: 'complete', node: process.version, platform: process.platform + '-' + process.arch,
    ...identity, artifacts, limit, http, direct }
}

assert.equal(process.argv.length, 3, 'pass the unpacked QUAL-00 directory')
const root = mkdtempSync(join(realpathSync(tmpdir()), 'pulse-pul-01-'))
let receipt
try { receipt = await check(root, resolve(process.argv[2])) }
finally { rmSync(root, { recursive: true, force: true }) }
console.log(JSON.stringify(receipt, null, 2))
