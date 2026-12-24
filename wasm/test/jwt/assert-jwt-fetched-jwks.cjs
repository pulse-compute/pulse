#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { generateKeyPairSync, sign } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { acceptanceToolchain } = require('../s3/acceptance-toolchain.cjs');

const packed = process.argv[2] && path.resolve(process.argv[2]);
const issuer = 'https://issuer.example';
const endpoint = issuer + '/jwks';
const exchange = issuer + '/token';
const now = 1800000000;
const json = ['content-type', 'application/json'];

function signingKey(kid) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig', key_ops: ['verify'] };
  function token(header = {}, claims = {}) {
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const input = encode({ alg: 'RS256', kid, ...header }) + '.' +
      encode({ iss: issuer, aud: 'client', sub: 'verified', exp: now + 60, ...claims });
    return input + '.' + sign('sha256', Buffer.from(input), privateKey).toString('base64url');
  }
  return { jwk, token };
}

function project(cwd) {
  fs.mkdirSync(path.join(cwd, '.pulse'));
  if (packed) {
    fs.copyFileSync(path.join(packed, 'package.json'), path.join(cwd, 'package.json'));
    fs.symlinkSync(path.join(packed, 'node_modules'), path.join(cwd, 'node_modules'), 'junction');
  } else {
    fs.mkdirSync(path.join(cwd, 'node_modules/@pulse-compute'), { recursive: true });
    for (const name of ['pulse', 'jwt']) fs.symlinkSync(path.resolve(__dirname, '../../../packages', name),
      path.join(cwd, 'node_modules/@pulse-compute', name), 'junction');
  }
  const config = { pulse: { entry: 'app.ts', defaultProfile: 'fastly-native', strict: true, crypto: ['RS256'] } };
  for (const host of ['node', 'fastly']) for (const target of ['native', 'javascript']) {
    const bindings = { backends: { [issuer]: 'issuer' }, dynamicBackends: false };
    config[host + '-' + target] = { host, target, ...(host === 'fastly' ? { fastly: { bindings } } : {}) };
  }
  fs.writeFileSync(path.join(cwd, '.pulse/config.ts'),
    `import {defineConfig} from '@pulse-compute/pulse'; export default defineConfig(scope => (${JSON.stringify(config)}))`);
  fs.writeFileSync(path.join(cwd, 'app.ts'), `import { Pulse } from '@pulse-compute/pulse'
import { jwt } from '@pulse-compute/jwt'
const app = new Pulse({auto:true})
app.get('/callback', async ctx => {
  const reply = await ctx.fetch('${exchange}', {method:'POST', body:'code=test'}).json<{id_token:string}>()
  const doc = await ctx.fetch('${endpoint}').json<{keys:{kty:'RSA', kid:string, n:string, e:string}[]}>()
  const result = await jwt.verify(ctx, reply.id_token, {
    issuer:'${issuer}', audience:'client', requiredClaims:['sub','exp'],
    algorithms:['RS256'], key:{type:'jwks', keys:doc.keys}
  })
  return ctx.text(result.claims.sub as string)
})
app.get('/bearer', async ctx => {
  const doc = await ctx.fetch('${endpoint}').json<{keys:{kty:'RSA', kid:string, n:string, e:string}[]}>()
  const result = await jwt.verify(ctx, jwt.bearer(ctx.req), {
    issuer:'${issuer}', algorithms:['RS256'], key:{type:'jwks', keys:doc.keys}
  })
  return ctx.text(result.claims.sub as string)
})
app.get('/singleton', async ctx => {
  const doc = await ctx.fetch('${endpoint}').json<{keys:{n:string}[]}>()
  const result = await jwt.verify(ctx, jwt.bearer(ctx.req), {
    algorithms:['RS256'], key:{type:'jwks', keys:[{kty:'RSA', e:'AQAB', n:doc.keys[0].n}]}
  })
  return ctx.text(result.claims.sub as string)
})
export default app
`);
}

function exercise(cwd) {
  const tc = acceptanceToolchain(packed);
  const resolve = profile => tc.resolveProject({ cwd, profile });
  for (const profile of ['node-native', 'node-javascript', 'fastly-javascript']) {
    assert.throws(() => tc.inspectProject(resolve(profile)), error =>
      error.code === 'PULSE_PACKAGE_TARGET_UNSUPPORTED' && error.detail.automaticFallback === false &&
      error.detail.missing.includes('jwt.verify.fetched-jwks'), profile);
  }
  const built = tc.buildProject(resolve('fastly-native'));
  const fastly = { wasm: fs.readFileSync(path.join(built.outDir, 'bin/main.wasm')) };
  const a = signingKey('old'), b = signingKey('current');
  const old = a.token(), current = b.token();
  let count = 0;
  function check(name, token, keys, code, fixture = {}, route = '/callback') {
    const sent = [];
    const callback = route === '/callback';
    const result = tc.executeFastlyNativePlatformCapabilities(fastly, {
      request: { method: 'GET', path: route, url: 'https://app.example' + route,
        headers: [['authorization', 'Bearer ' + (callback ? old : token)]] },
      clockUnixSeconds: now, allowHandledJwtError: true, allowHandledTransportError: true,
      fixtures: {
        [exchange]: { status: 200, headers: [json], body: JSON.stringify({ id_token: token }) },
        [endpoint]: { status: 200, headers: [json], body: JSON.stringify({ keys }), ...fixture }
      },
      onOutboundRequest: request => sent.push(request)
    });
    assert.deepEqual(sent.map(r => [r.method, r.url]),
      [...(callback ? [['POST', exchange]] : []), ['GET', endpoint]], name);
    assert.equal(sent.at(-1).cacheOverride, 1, name);
    assert.ok(sent.every(r => !r.headers.some(([k]) => k.toLowerCase() === 'authorization')), name);
    const status = result.response.status;
    if (code === 'transport') assert.equal(status, 502, name);
    else {
      assert.equal(result.instance.exports.pulse_fastly_jwt_error(), code, name);
      assert.equal(status, code ? 500 : 200, name);
    }
    assert.equal(result.response.body === 'verified', !code, name);
    const output = JSON.stringify([result.response, result.logs, result.trace]);
    for (const value of [token, old, a.jwk.n, b.jwk.n]) assert.ok(!output.includes(value), name);
    count++;
  }
  check('sequential bearer', current, [a.jwk, b.jwk], 0, {}, '/bearer');
  check('initial', old, [a.jwk], 0);
  check('overlap, old', old, [a.jwk, b.jwk], 0);
  check('overlap, new second', current, [a.jwk, b.jwk], 0);
  check('rotated', current, [b.jwk], 0, { headers: [['content-type', 'application/jwk-set+json; charset=utf-8'], ['age','0']] });
  check('retired', old, [b.jwk], 6);
  check('replaced under same kid', old, [{ ...b.jwk, kid: a.jwk.kid }], 7);
  check('unknown kid', a.token({ kid: 'other' }), [a.jwk], 6);
  check('kid required', a.token({ kid: undefined }), [a.jwk], 6);
  check('duplicate kid', old, [a.jwk, { ...b.jwk, kid: a.jwk.kid }], 6);
  check('wrong issuer', a.token({}, { iss: issuer + '/' }), [a.jwk], 9);
  check('wrong audience', a.token({}, { aud: 'other' }), [a.jwk], 9);
  check('expired', a.token({}, { exp: now }), [a.jwk], 9);
  check('header cannot select a source', b.token({ kid:'old', jku:'https://other.example/keys', jwk:b.jwk }), [a.jwk], 7);
  check('valid before outage', current, [b.jwk], 0);
  check('error with valid body', current, [b.jwk], 6, { status:503 });
  check('transport failure', current, [b.jwk], 'transport', { transportStatus:1 });
  check('no redirect', current, [b.jwk], 6, { status:302, headers:[json, ['location', issuer + '/other']] });
  check('no stale copy', current, [b.jwk], 6, { status:304 });
  check('aged response', current, [b.jwk], 6, { headers:[json, ['age','1']] });
  check('wrong media type', current, [b.jwk], 6, { headers:[['content-type', 'text/plain']] });
  check('ambiguous age', current, [b.jwk], 6, { headers:[json, ['age','0'], ['age','12']] });
  check('ambiguous type', current, [b.jwk], 6, { headers:[json, ['content-type','text/plain']] });
  check('missing type', current, [b.jwk], 6, { headers:[] });
  check('empty set', current, [], 6);
  check('missing keys', current, [], 6, { body:'{}' });
  check('truncated', current, [], 6, { body:'{"keys":[' });
  const body = JSON.stringify({ keys: [b.jwk] });
  check('duplicate field', current, [], 6, { body:body.replace('"kid":', '"kid":"other","kid":') });
  check('byte limit', current, [], 0, { body:body.padEnd(16384) });
  check('too large', current, [], 6, { body:body.padEnd(16385) });
  const full = Array.from({length:16}, (_, i) => ({ ...b.jwk, kid: i ? 'key-' + i : 'current' }));
  check('entry limit', current, full, 0);
  check('too many keys', current, [...full, a.jwk], 6);
  for (const patch of [{ kid:undefined }, { kid:'' }, { kid:'x'.repeat(257) }, { n:'invalid' }, { e:'AA' },
    { kty:'oct' }, { d:'private' }, { alg:'HS256' }, { use:'enc' }, { key_ops:['sign'] }]) {
    check('invalid unselected key ' + Object.keys(patch)[0], current, [b.jwk, { ...a.jwk, ...patch }], 6);
  }
  check('restored', current, [b.jwk], 0);
  const single = { ...a.jwk, kid:undefined };
  const plain = a.token({ kid:undefined });
  check('single unkeyed', plain, [single], 0, {}, '/singleton');
  check('singleton issuer defaults to origin', a.token({ kid:undefined }, { iss:'other' }), [single], 9, {}, '/singleton');
  check('single keyed', old, [a.jwk], 0, {}, '/singleton');
  check('no first key fallback', old, [a.jwk, b.jwk], 6, {}, '/singleton');
  check('no key id fallback', current, [single], 6, {}, '/singleton');
  console.log(`ok - ${count} Fastly Native JWKS checks and three unsupported targets`);
}

const cwd = fs.mkdtempSync(path.join(packed || __dirname, '.jwt-fetched-'));
try {
  project(cwd);
  exercise(cwd);
} finally {
  fs.rmSync(cwd, { recursive:true, force:true });
}
