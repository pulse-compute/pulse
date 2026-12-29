const object = { endpoint: 'https://object.example.test', region: 'us-east-1',
  bucket: 'editions', maxTextBytes: 2097152, timeoutMs: 10000 }
const reader = { ...object, accessKeyIdSecret: 'READER_ID', secretAccessKeySecret: 'READER_SECRET' }
const writer = { ...object, accessKeyIdSecret: 'WRITER_ID', secretAccessKeySecret: 'WRITER_SECRET' }
export const node = { maxDurationMs: 30000, bindings: { s3: { reader, writer } } }
const fastly = {
  maxDurationMs: 30000, build: { name: 'edition-probe' },
  bindings: {
    secretStore: 'probe_secrets', dynamicBackends: false, kv: { heads: 'probe_heads' },
    s3: { reader: { ...reader, backend: 'objects' }, writer: { ...writer, backend: 'objects' } },
  },
}
const schemas = { maxBytes: 2097152 }

export const profiles = {
  pulse: { entry: 'app.ts', schema: 'schemas.ts', defaultProfile: 'native', strict: true,
    crypto: ['SHA-256', 'HMAC-SHA256'] },
  js: { host: 'node', target: 'javascript', outDir: 'js', schemas, node },
  native: { host: 'node', target: 'native', outDir: 'native', schemas, node },
  edge: { host: 'fastly', target: 'native', outDir: 'edge', schemas, fastly },
  excluded: { host: 'fastly', target: 'javascript', outDir: 'excluded', schemas, fastly: { bindings: fastly.bindings } },
}

export const config = "import { defineConfig } from '@pulse-compute/pulse'\n" +
  'export default defineConfig(scope => (' + JSON.stringify(profiles, null, 2) + '))\n'
