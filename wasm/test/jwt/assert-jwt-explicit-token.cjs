#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { generateKeyPairSync, sign } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { acceptanceToolchain } = require('../s3/acceptance-toolchain.cjs');

const withStatus = process.argv[2] === '--status';
const install = process.argv[withStatus ? 3 : 2];
const packed = install && path.resolve(install);
const issuer = 'https://issuer.example';
const endpoint = issuer + '/token';
const bindings = { backends: { [issuer]: 'issuer' }, dynamicBackends: false };
const now = 1800000000;
const nonce = 'transaction-fixture';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key' };

function token(overrides = {}) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { iss: issuer, aud: 'client', exp: now + 60, iat: now, sub: 'callback',
    nonce, privateClaim: 'sensitive-claim-value', ...overrides };
  const input = encode({ alg: 'RS256', kid: jwk.kid }) + '.' + encode(claims);
  return input + '.' + sign('sha256', Buffer.from(input), privateKey).toString('base64url');
}

function writeProject(cwd) {
  fs.mkdirSync(path.join(cwd, '.pulse'));
  if (packed) {
    fs.copyFileSync(path.join(packed, 'package.json'), path.join(cwd, 'package.json'));
    fs.symlinkSync(path.join(packed, 'node_modules'), path.join(cwd, 'node_modules'), 'junction');
  } else {
    fs.mkdirSync(path.join(cwd, 'node_modules/@pulse-compute'), { recursive: true });
    for (const name of ['pulse', 'jwt']) fs.symlinkSync(path.resolve(__dirname, '../../../packages', name),
      path.join(cwd, 'node_modules/@pulse-compute', name), 'junction');
  }
  if (withStatus) fs.writeFileSync(path.join(cwd, 'schemas.ts'), `import { defineSchemaRegistry, schema } from '@pulse-compute/pulse/schema'
export interface Reply { id_token: string, access_token: string }
export interface OptionalReply { id_token: string, access_token?: string, token_type?: string }
export default defineSchemaRegistry({ schemas: {
  'app.Reply': schema<Reply>(), 'app.OptionalReply': schema<OptionalReply>()
} })
`);
  const policy = JSON.stringify({ algorithms: ['RS256'], key: { type: 'jwks', keys: [jwk] },
    issuer, audience: 'client', requiredClaims: ['sub', 'exp', 'iat'] });
  // Keep the required-field control beside the optional response from #708.
  const exchange = (route, schema) => `app.get('${route}', async ctx => {
  const reply = await ctx.fetch('${endpoint}', {method:'POST', body:'code=test'}).jsonWithStatus<{id_token:string}>('${schema}')
  if (reply.status !== 200 || !reply.value) return ctx.text('denied', {status:403})
  const verified = await jwt.verify(ctx, reply.value.id_token, ${policy})
  return ctx.text(verified.claims.sub as string)
})
`;
  // The application owns the expected nonce. The constant stands in for a
  // previously loaded transaction. No token endpoint value selects the key.
  fs.writeFileSync(path.join(cwd, 'app.ts'), `import { Pulse } from '@pulse-compute/pulse'
import { jwt } from '@pulse-compute/jwt'
const app = new Pulse({auto:true})
${withStatus ? exchange('/exchange', 'app.Reply') + exchange('/optional', 'app.OptionalReply') : `app.get('/callback', async ctx => {
  const exchange = await ctx.fetch('${endpoint}', {method:'POST', body:'code=test'}).json<{id_token?: string}>()
  const verified = await jwt.verify(ctx, exchange.id_token, ${policy})
  if (verified.claims.nonce !== '${nonce}') return ctx.text('denied', {status:403})
  return ctx.text(verified.claims.sub as string)
})
`}app.get('/bearer', async ctx => {
  const identity = await jwt.verify(ctx, jwt.bearer(ctx.req), ${policy})
  return ctx.text(identity.claims.sub as string)
})
export default app
`);
  const config = { pulse: { entry: 'app.ts', ...(withStatus ? { schema: 'schemas.ts' } : {}), defaultProfile: 'node-native', strict: true, crypto: ['RS256'] } };
  for (const host of ['node', 'fastly']) for (const target of ['native', 'javascript']) {
    config[host + '-' + target] = { host, target, ...(host === 'fastly' ? { fastly: { bindings } } : {}) };
  }
  fs.writeFileSync(path.join(cwd, '.pulse/config.ts'),
    `import {defineConfig} from '@pulse-compute/pulse'; export default defineConfig(scope => (${JSON.stringify(config)}))`);
}

async function exercise(cwd) {
  const tc = acceptanceToolchain(packed);
  const resolve = profile => tc.resolveProject({ cwd, profile });
  const node = resolve('node-native');
  const native = tc.compileNativeProjectInMemory(node).native;
  const codecs = packed
    ? createRequire(path.join(packed, 'package.json'))('@pulse-compute/wasm-schema-json/compiler/canonical-schema-codecs')
    : require('../../packages/schema-json/src/compiler/canonical-schema-codecs');
  const schemaCodecs = withStatus
    ? codecs.createCanonicalSchemaCodecs(tc.compileProject(node).schema.bundle.registry) : undefined;
  const built = tc.buildProject(resolve('fastly-native'));
  const fastly = { wasm: fs.readFileSync(path.join(built.outDir, 'bin/main.wasm')) };
  const js = tc.prepareJavascriptApplication(resolve('node-javascript')).loaded.application;
  const fastlyJs = packed
    ? createRequire(path.join(packed, 'package.json'))('@pulse-compute/provider-fastly/javascript/runtime-host')
    : require('../../../packages/provider-fastly/src/javascript/runtime-host.js');
  assert.equal(tc.inspectProject(resolve('fastly-javascript')).provider.targetSupport.project.status, 'eligible');
  const valid = token();
  const alternate = token({ sub: 'header' });
  const authorization = 'Bearer ' + alternate;
  const rows = withStatus ? [
    { name: 'status projection', upstream: 200, value: valid, authorization },
    { name: 'optional fields present', upstream: 200, value: valid, authorization,
      optional: { access_token: 'unused-access-value', token_type: 'Bearer' } },
    { name: 'optional fields absent', upstream: 200, value: valid, authorization, optional: {} },
    { name: 'bad compact', upstream: 200, value: 'invalid-compact-input', authorization, error: 'MALFORMED' },
    { name: 'unexpected success status', upstream: 201, value: valid, denied: true },
    { name: 'declined exchange', upstream: 400, value: valid, authorization, denied: true },
    { name: 'unavailable exchange', upstream: 503, value: valid, denied: true },
  ] : [
    { name: 'direct', value: valid },
    { name: 'independent', value: valid, authorization },
    { name: 'missing', authorization, error: 'TOKEN_REQUIRED' },
    { name: 'empty', value: '', error: 'TOKEN_REQUIRED' },
    { name: 'null', value: null, error: 'MALFORMED' },
    { name: 'non-string', value: [valid], error: 'MALFORMED' },
    { name: 'malformed', value: 'invalid-compact-input', error: 'MALFORMED' },
    { name: 'prefixed', value: authorization, error: 'MALFORMED' },
    { name: 'oversized', value: 'a'.repeat(16385), error: 'LIMIT_EXCEEDED' },
    { name: 'bad signature', value: valid.split('.').slice(0, 2).join('.') + '.' + alternate.split('.')[2], error: 'SIGNATURE_INVALID' },
    { name: 'expired', value: token({ exp: now }), error: 'CLAIMS_INVALID' },
    { name: 'issuer', value: token({ iss: 'other' }), error: 'CLAIMS_INVALID' },
    { name: 'audience', value: token({ aud: 'other' }), error: 'CLAIMS_INVALID' },
    { name: 'missing exp', value: token({ exp: undefined }), error: 'CLAIMS_INVALID' },
    { name: 'missing nonce', value: token({ nonce: undefined }), denied: true },
    { name: 'wrong nonce', value: token({ nonce: 'other' }), denied: true },
    { name: 'bearer', bearer: true, authorization },
    { name: 'missing bearer', bearer: true, error: 'TOKEN_REQUIRED' },
    { name: 'wrong scheme', bearer: true, authorization: 'Basic invalid', error: 'BEARER_INVALID' }
  ];
  const nativeCodes = ['OK', 'TOKEN_REQUIRED', 'BEARER_INVALID', 'MALFORMED', 'LIMIT_EXCEEDED',
    'ALGORITHM_NOT_ALLOWED', 'KEY_INVALID', 'SIGNATURE_INVALID', 'CLOCK_INVALID', 'CLAIMS_INVALID'];
  const modes = ['fastly-native', 'node-native', 'node-javascript', 'fastly-javascript'];
  for (const mode of modes) for (const row of rows) {
    const label = mode + ' / ' + row.name;
    const route = row.optional ? '/optional' : row.bearer ? '/bearer' : row.upstream ? '/exchange' : '/callback';
    const request = { method: 'GET', path: route, url: 'https://app.example' + route,
      headers: row.authorization ? [['authorization', row.authorization]] : [] };
    const body = JSON.stringify({ id_token: row.value, ...(row.optional ?? { access_token: 'unused-access-value' }) });
    const observed = [], sent = [];
    const options = {
      strict: true, bindings, schemaCodecs, onEffectObservation: event => observed.push(event), log: event => observed.push(event),
      fetchImplementation: async (url, init) => {
        sent.push({ url: String(url), method: init.method, headers: init.headers });
        return new Response(body, { status: row.upstream || 200, headers: { 'content-type': 'application/json' } });
      }
    };
    const clock = () => ({ trusted: true, unixEpochSeconds: now });
    let status, text, failure;
    try {
      if (mode === 'fastly-native') {
        const result = tc.executeFastlyNativePlatformCapabilities(fastly, { request, clockUnixSeconds: now,
          fixtures: { [endpoint]: { status: row.upstream || 200, headers: [['content-type', 'application/json']], body } },
          onOutboundRequest: req => sent.push(req), allowHandledJwtError: true });
        status = result.response.status;
        text = result.response.body;
        observed.push(result.logs, result.trace, result.response.headers);
        const code = result.instance.exports.pulse_fastly_jwt_error();
        if (code) failure = 'PULSE_JWT_' + nativeCodes[code];
      } else if (mode === 'node-native') {
        const result = await tc.executeCanonicalNativeModule(native, tc.driver.executionOptions(node.providerConfig,
          { ...options, request, captureJwtWallClock: clock }));
        status = result.response.status;
        text = result.response.body;
        observed.push(result.trace, result.logs, result.response.headers);
      } else {
        const execute = mode === 'node-javascript' ? tc.executeNodeJavascriptApplication : fastlyJs.executeFastlyJavascriptApplication;
        const response = await execute(js, new Request(request.url, { headers: request.headers }),
          { ...options, jwtCaptureWallClock: clock });
        status = response.status;
        text = await response.text();
        observed.push([...response.headers]);
      }
    } catch (error) {
      observed.push(error, error.message, error.stack);
      failure = error.code;
      if (!failure || !row.error) throw error;
    }
    const diagnostics = JSON.stringify([text, observed]);
    for (const sensitive of [valid, alternate, 'sensitive-claim-value', 'unused-access-value', 'invalid-compact-input',
      typeof row.value === 'string' && row.value]) {
      if (sensitive) assert.equal(diagnostics.includes(sensitive), false, label + ' leaked sensitive data');
    }
    if (row.error && mode.endsWith('-javascript')) {
      // The JS router deliberately masks unhandled errors at the HTTP boundary.
      assert.equal(status, 500, label);
      assert.equal(text, 'Internal Server Error', label);
    } else {
      assert.equal(failure, row.error && 'PULSE_JWT_' + row.error, label);
    }
    assert.equal(sent.length, row.bearer ? 0 : 1, label);
    for (const outbound of sent) {
      assert.equal(outbound.url, endpoint, label);
      assert.equal(outbound.method, 'POST', label);
      assert.equal(new Headers(outbound.headers).has('authorization'), false, label);
    }
    if (row.error) {
      assert.ok(status === undefined || status >= 400, label);
    } else {
      assert.equal(status, row.denied ? 403 : 200, label);
      assert.equal(text, row.denied ? 'denied' : row.bearer ? 'header' : 'callback', label);
    }
  }
  console.log('ok -', rows.length * modes.length, withStatus ? 'status-aware JWT cases across four targets' : 'explicit JWT and Bearer cases across four targets');
}

// Schema projection may drop unrecognized properties. The provider must
// validate the original document before projecting the application value.
function strictKeys(cwd) {
  const tc = acceptanceToolchain(packed);
  fs.writeFileSync(path.join(cwd, 'schemas.ts'), `import { defineSchemaRegistry, schema } from '@pulse-compute/pulse/schema'
export interface Reply { id_token: string }
export interface KeySet { keys: { kty: string, n: string, e: string, kid: string, use: string }[] }
export default defineSchemaRegistry({ schemas: { 'app.Reply': schema<Reply>(), 'app.Keys': schema<KeySet>() } })
`);
  const keys = issuer + '/jwks';
  fs.writeFileSync(path.join(cwd, 'app.ts'), `import { Pulse } from '@pulse-compute/pulse'
import { jwt } from '@pulse-compute/jwt'
const app = new Pulse({auto:true})
app.get('/direct', async ctx => {
  const reply = await ctx.fetch('${endpoint}', {method:'POST', body:'code=test'}).jsonWithStatus<{id_token:string}>('app.Reply')
  if (reply.status !== 200 || !reply.value) return ctx.text('denied', {status:403})
  const doc = await ctx.fetch('${keys}').json('app.Keys')
  const result = await jwt.verify(ctx, reply.value.id_token, {
    issuer:'${issuer}', audience:'client', algorithms:['RS256'], key:{type:'jwks',keys:doc.keys}
  })
  return ctx.text(result.claims.sub as string)
})
app.get('/grouped', async ctx => {
  const reply = await ctx.fetch('${endpoint}', {method:'POST', body:'code=test'}).json('app.Reply')
  const doc = await ctx.fetch('${keys}').json('app.Keys')
  const result = await jwt.verify(ctx, reply.id_token, {
    issuer:'${issuer}', audience:'client', algorithms:['RS256'], key:{type:'jwks',keys:doc.keys}
  })
  return ctx.text(result.claims.sub as string)
})
export default app
`);
  const built = tc.buildProject(tc.resolveProject({cwd, profile:'fastly-native'}));
  const wasm = fs.readFileSync(path.join(built.outDir, 'bin/main.wasm'));
  const valid = { ...jwk, use:'sig' };
  for (const route of ['/direct', '/grouped']) {
    const run = key => tc.executeFastlyNativePlatformCapabilities({wasm}, {
      clockUnixSeconds: now, allowHandledJwtError: true,
      request: { method:'GET', path:route, url:'https://app.example' + route },
      fixtures: {
        [endpoint]: { status:200, json:{ id_token:token() } },
        [keys]: { status:200, json:{ keys:[key] } }
      }
    });
    assert.equal(run(valid).response.body, 'callback', route);
    assert.equal(run({ ...valid, d:'private' }).instance.exports.pulse_fastly_jwt_error(), 6, route);
    // Missing use is valid for RS256 but rejected by this application's schema.
    assert.throws(() => run(jwk), e => e.detail?.lastError === 1005, route);
  }
  console.log('ok - direct and grouped fetched keys enforce both raw JWKS and registered schemas');
}

async function main() {
  const cwd = fs.mkdtempSync(path.join(packed || __dirname, '.jwt-explicit-'));
  try {
    writeProject(cwd);
    await exercise(cwd);
    if (withStatus) strictKeys(cwd);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}
main().catch(error => {
  console.error(error.stack);
  process.exitCode = 1;
});
