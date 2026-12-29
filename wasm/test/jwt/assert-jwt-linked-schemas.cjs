#!/usr/bin/env node
'use strict';

// A guest-linked primary may contain no call_indirect. Schema shapes projected
// through json-as values must therefore link beside ES256/RS256 verification
// without relaxing that audit, and must keep the ordinary codec semantics.
const assert = require('node:assert/strict');
const { generateKeyPairSync, sign } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { acceptanceToolchain } = require('../s3/acceptance-toolchain.cjs');
const { appendLinkedSchemaArgs } = require('../../packages/build-support/src/native-optimization.js');
const Transform = require('../../packages/build-support/src/linked-schema-calls-transform.cjs');

const now = 1800000000;
const issuer = 'https://issuer.example';
const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key' };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const input = encode({ alg: 'ES256', kid: jwk.kid }) + '.'
  + encode({ iss: issuer, aud: 'client', sub: 'caller', iat: now, exp: now + 60 });
const signature = sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' });
const valid = 'Bearer ' + input + '.' + signature.toString('base64url');
signature[0] ^= 1;
const forged = 'Bearer ' + input + '.' + signature.toString('base64url');

function assertTransform() {
  for (const [linked, schemas, count] of [[true, true, 2], [true, false, 0], [false, true, 0]]) {
    const args = [];
    appendLinkedSchemaArgs(args, linked, schemas);
    assert.equal(args.length, count, 'only a linked primary with schema codecs is patched');
  }
  assert.throws(() => new Transform().afterParse({ sources: [] }), /pinned json-as/);
  assert.throws(() => new Transform().afterParse({
    sources: [{ internalPath: '~lib/json-as/assembly/index', text: 'changed' }]
  }), /pinned json-as/);
}

function writeProject(cwd) {
  fs.mkdirSync(path.join(cwd, '.pulse'));
  fs.mkdirSync(path.join(cwd, 'node_modules/@pulse-compute'), { recursive: true });
  for (const name of ['pulse', 'jwt']) fs.symlinkSync(path.resolve(__dirname, '../../../packages', name),
    path.join(cwd, 'node_modules/@pulse-compute', name), 'junction');
  fs.writeFileSync(path.join(cwd, 'schemas.ts'), `import { defineSchemaRegistry, schema, type JsonValue, type ScalarRecord } from '@pulse-compute/pulse/schema'
export interface Required { name: string, note: string }
export interface Optional { name: string, note?: string, count?: number, nested?: { tags?: string[] } }
export interface Open { name: string, labels: ScalarRecord, extra?: JsonValue }
export default defineSchemaRegistry({ schemas: {
  'app.Required': schema<Required>(), 'app.Optional': schema<Optional>(), 'app.Open': schema<Open>()
} })
`);
  const policy = JSON.stringify({ algorithms: ['ES256'], key: { type: 'jwk', key: jwk },
    issuer, audience: 'client', requiredClaims: ['sub', 'exp'] });
  const route = (name, type) => `app.post('/${name}', async ctx => {
  const identity = await jwt.verify(ctx, jwt.bearer(ctx.req), ${policy})
  if (!identity.claims.sub) return ctx.text('denied', {status:403})
  const body = await ctx.req.json<${type}>('app.${type}')
  return ctx.json(body, {schema:'app.${type}'})
})
`;
  fs.writeFileSync(path.join(cwd, 'app.ts'), `import { Pulse } from '@pulse-compute/pulse'
import { jwt } from '@pulse-compute/jwt'
import type { Open, Optional, Required } from './schemas.js'
const app = new Pulse({auto:true})
${route('required', 'Required')}${route('optional', 'Optional')}${route('open', 'Open')}export default app
`);
  const config = { pulse: { entry: 'app.ts', schema: 'schemas.ts', defaultProfile: 'node-native', strict: true, crypto: ['ES256'] },
    'node-native': { host: 'node', target: 'native' }, 'fastly-native': { host: 'fastly', target: 'native' } };
  fs.writeFileSync(path.join(cwd, '.pulse/config.ts'),
    `import {defineConfig} from '@pulse-compute/pulse'; export default defineConfig(scope => (${JSON.stringify(config)}))`);
}

const labels = count => Object.fromEntries(Array.from({ length: count }, (_, i) => ['k' + (count - i), i]));
const accepted = [
  ['required', { name: 'a', note: 'present' }],
  ['optional', { name: 'a' }],
  ['optional', { name: 'a', note: 'quote " and é', count: 2.5, nested: { tags: ['x', ''] } }],
  ['optional', { name: 'a', nested: {} }],
  ['open', { name: 'a', labels: {} }],
  ['open', { name: 'a', labels: { zeta: 1, 'é': true, alpha: null, alphabet: 'b', Z: 'upper' }, extra: { list: [1, null, { deep: false }] } }],
  ['open', { name: 'a', labels: labels(32), extra: null }]
];
const rejected = [
  ['required', { name: 'a' }],
  ['optional', { name: 'a', note: 5 }],
  ['optional', { name: 'a', note: null }],
  ['optional', { note: 'name is required' }],
  ['open', { name: 'a', labels: { nested: {} } }],
  ['open', { name: 'a', labels: labels(33) }]
];

async function exercise(cwd) {
  const tc = acceptanceToolchain();
  const node = tc.resolveProject({ cwd, profile: 'node-native' });
  const native = tc.compileNativeProjectInMemory(node).native;
  const built = tc.buildProject(tc.resolveProject({ cwd, profile: 'fastly-native' }));
  const fastly = { wasm: fs.readFileSync(path.join(built.outDir, 'bin/main.wasm')) };
  function requestFor(route, body, authorization) {
    return { method: 'POST', path: '/' + route, url: 'https://app.example/' + route, body: JSON.stringify(body),
      headers: [['content-type', 'application/json'], ['authorization', authorization]] };
  }
  async function run(mode, request) {
    if (mode === 'fastly-native') return tc.executeFastlyNativePlatformCapabilities(fastly, { request, clockUnixSeconds: now }).response;
    return (await tc.executeCanonicalNativeModule(native, tc.driver.executionOptions(node.providerConfig, {
      request, strict: true, captureJwtWallClock: () => ({ trusted: true, unixEpochSeconds: now })
    }))).response;
  }
  let cases = 0;
  for (const mode of ['node-native', 'fastly-native']) {
    for (const [route, body] of accepted) {
      const response = await run(mode, requestFor(route, body, valid));
      assert.equal(response.status, 200, `${mode} /${route}`);
      const value = JSON.parse(response.body);
      assert.deepEqual(value, body, `${mode} /${route}`);
      // Integer-like names would be reordered by JSON.parse; these fixtures have none.
      if (value.labels) assert.deepEqual(Object.keys(value.labels), Object.keys(body.labels).sort(), `${mode} canonical key order`);
      cases++;
    }
    for (const [route, body] of rejected) {
      await assert.rejects(run(mode, requestFor(route, body, valid)), error => mode === 'node-native'
        ? error.code === 'PULSE_SCHEMA_DECODE'
        : error.code === 'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_MOCK_EXECUTION_FAILED' && error.detail?.lastError === 1005,
      `${mode} /${route} must reject the schema value`);
      cases++;
    }
    const request = requestFor('optional', { name: 'a' }, forged);
    if (mode === 'node-native') {
      await assert.rejects(run(mode, request), { code: 'PULSE_JWT_SIGNATURE_INVALID' });
    } else {
      // The mock wraps both schema and JWT failures in the same execution error.
      // Inspect the handled JWT failure and its precise reason in the guest.
      const result = tc.executeFastlyNativePlatformCapabilities(fastly, {
        request, clockUnixSeconds: now, allowHandledJwtError: true
      });
      assert.ok(result.response.status >= 400, 'forged signature must not succeed');
      assert.equal(result.instance.exports.pulse_fastly_last_error(), 1008, 'JWT failure');
      assert.equal(result.instance.exports.pulse_fastly_jwt_error(), 7, 'SIGNATURE_INVALID');
    }
    cases++;
  }
  console.log(`ok - ${cases} optional, ScalarRecord and JsonValue cases beside linked ES256 on Node and Fastly Native`);
}

async function main() {
  assertTransform();
  const cwd = fs.mkdtempSync(path.join(__dirname, '.jwt-linked-schemas-'));
  try {
    writeProject(cwd);
    await exercise(cwd);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}
main().catch(error => {
  console.error(error.stack);
  process.exitCode = 1;
});
