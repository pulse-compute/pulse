import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { node, profiles } from './profiles.mjs'

const secrets = { WRITER_ID: 'writer', READER_ID: 'reader', WRITER_SECRET: 'test-write', READER_SECRET: 'test-read' }
const origin = 'https://object.example.test/editions/'

// No network. Both transports must actually send a signed conditional PUT and
// use the separate reader binding. Model outcomes at the storage boundary.
function storage() {
  const objects = new Map()
  const io = []
  let interruptedPut
  function send(url, { method, body, headers }) {
    assert.ok(url.startsWith(origin))
    const key = url.slice(origin.length)
    const h = new Headers(headers)
    const credential = method === 'PUT' ? 'writer' : 'reader'
    assert.ok(h.get('authorization')?.includes('Credential=' + credential + '/'))
    let status = 200
    let bytes = Buffer.alloc(0)
    if (method === 'PUT') {
      assert.equal(h.get('if-none-match'), '*')
      if (objects.has(key)) status = 412
      else if (interruptedPut !== 'before') objects.set(key, Buffer.from(body))
      if (interruptedPut) {
        interruptedPut = undefined
        status = 503
      }
    } else {
      assert.equal(method, 'GET')
      if (objects.has(key)) bytes = Buffer.from(objects.get(key))
      else status = 404
    }
    io.push({ method, key, status })
    return { status, body: bytes, headers: [['content-length', String(bytes.length)]] }
  }
  return { objects, io, send, losePut(when) { interruptedPut = when } }
}

export function host(dir, target) {
  const load = createRequire(join(dir, 'package.json'))
  const store = storage()
  const writes = []
  let interrupt
  let execute
  if (target === 'edge') {
    const testing = './node_modules/@pulse-compute/provider-fastly/src/testing/'
    const { executeFastlyNativePlatformCapabilities } = load(testing + 'native-platform-capabilities-host.js')
    const authority = load(testing + 'conditional-kv-host.js').createConditionalKvAuthority()
    authority.stores.set('probe_heads', new Map())
    const wasm = readFileSync(join(dir, 'edge/bin/main.wasm'))
    execute = request => {
      // The ABI host selects the fixture before calling onOutboundRequest.
      const reply = {}
      return executeFastlyNativePlatformCapabilities(wasm, {
        request, secretStore: 'probe_secrets', secrets, clockUnixSeconds: 1800000000,
        fixtures: { objects: new Proxy({}, { get: () => reply }) },
        onOutboundRequest(r) { Object.assign(reply, store.send(r.url, r)) },
        conditionalKv: { authority, onCall(stage, event) {
          if (stage === 'insert') writes.push(event.condition === undefined ? 'insert' : 'cas')
          if (stage === 'insert' && interrupt === 'before') {
            interrupt = undefined
            return { status: 1 }
          }
          if (stage === 'insert_wait' && interrupt === 'after') {
            interrupt = undefined
            return { status: 1 }
          }
        } },
      })
    }
  } else {
    const { createNodeKvReference } = load('./node_modules/@pulse-compute/provider-node/src/runtime/conditional-kv.js')
    const kvReference = createNodeKvReference({ kvInstanceId: 'proof', kvHooks: {
      dispatch(e) {
        if (e.kind !== 'kv.getVersioned') writes.push(e.kind === 'kv.insertIfAbsent' ? 'insert' : 'cas')
        if (interrupt === 'before' && e.kind !== 'kv.getVersioned') {
          interrupt = undefined
          throw new Error('lost before commit')
        }
      },
      afterCommit() {
        if (interrupt === 'after') {
          interrupt = undefined
          throw new Error('lost reply')
        }
      },
    } })
    const options = {
      ...node.bindings, secrets, kvReference, maxDurationMs: node.maxDurationMs,
      maxStructuredBodyBytes: profiles[target].schemas.maxBytes,
      schemaCodecs: load('./' + target + '/schema-json-codecs.cjs'), strict: true,
      s3FetchImplementation(url, request) {
        const reply = store.send(url, request)
        return new Response(reply.body, reply)
      },
    }
    if (target === 'js') {
      const { executeNodeJavascriptApplication } = load('@pulse-compute/provider-node/javascript/runtime-host')
      const app = load('./js/index.cjs')
      execute = async request => {
        const rejected = []
        const r = await executeNodeJavascriptApplication(app, new Request(request.url, request), {
          ...options,
          onEffectObservation(event) {
            if (event.status === 'rejected') rejected.push([event.effect.kind, event.error.code])
          },
        })
        return { response: { status: r.status, body: await r.text() }, rejected }
      }
    } else {
      assert.equal(target, 'native')
      const { executeCanonicalNativeModule } = load('@pulse-compute/wasm-host-runtime/runtime/canonical-native-host')
      const { createNodeProviderAdapter } = load('@pulse-compute/provider-node/runtime/canonical-api-runtime')
      const compiled = { wasm: readFileSync(join(dir, 'native/canonical-native.wasm')),
        plan: load('./native/canonical-native-plan.json') }
      const providerAdapter = createNodeProviderAdapter(options)
      execute = request => executeCanonicalNativeModule(compiled, { ...options, request, providerAdapter })
    }
  }

  async function call(path, value = '') {
    const body = typeof value === 'string' ? value : JSON.stringify(value)
    const request = { path, url: 'https://fixture.test' + path, method: 'POST', body }
    // Serial, isolated process. Observe the unmodified instance, never edit guest bytes.
    const Original = WebAssembly.Instance
    let guest
    if (target !== 'js') WebAssembly.Instance = class extends Original {
      constructor(...args) { super(...args); guest = this.exports }
    }
    try {
      const result = await execute(request)
      const { status, body } = result.response
      const memory = target === 'edge' ? {
        bytes: Number(guest.pulse_fastly_memory_bytes()), values: Number(guest.pulse_fastly_memory_values()),
      } : result.memory
      const linear = guest?.memory.buffer.byteLength
      if (target !== 'js') {
        assert.ok(memory.bytes > 0 && memory.bytes <= 2 ** 26)
        assert.ok(memory.values > 0 && memory.values <= 2 ** 20)
        assert.ok(linear > 0 && linear <= 2 ** 28)
      }
      return { status, body, memory, linear, rejected: result.rejected }
    } finally {
      WebAssembly.Instance = Original
    }
  }
  return { ...store, writes, call, loseReply(when) { interrupt = when } }
}
