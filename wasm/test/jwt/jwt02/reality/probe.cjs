'use strict';
const assert = require('node:assert/strict'), crypto = require('node:crypto');
const http = require('node:http'), https = require('node:https');
const { asset } = require('../../../qualification/stab03/fixture.cjs');
const { hash } = require('./bundle.cjs');
function token(keys, subject = 'reader', expired = false) {
  const now = Math.floor(Date.now() / 1000);
  const input = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture', typ: 'JWT' })).toString('base64url') + '.' +
    Buffer.from(JSON.stringify({ iss: 'composed-fixture', aud: 'consumer', sub: subject, iat: now - 60, exp: now + (expired ? -30 : 600) })).toString('base64url');
  return input + '.' + crypto.sign('sha256', Buffer.from(input), keys.privateKey).toString('base64url');
}
function request(base, route, keys, body, options = {}) {
  const url = new URL(route, base).href, method = options.method || (body === undefined ? 'GET' : 'POST');
  const scope = options.scope || (route === '/worker' ? 'worker' : 'ingress');
  const issued = String(options.issued || Date.now());
  const message = options.control ? url : scope + '\n' + (options.signedMethod || method) + '\n' + (options.signedUrl || url) + '\n' + issued;
  const tag = crypto.createHmac('sha256', keys[scope === 'worker' ? 'WORKER_KEY' : 'INGRESS_KEY']).update(message).digest('hex');
  const headers = { 'x-proof-issued': issued, 'x-proof': options.badProof ? '0'.repeat(64) : tag, 'cache-control': 'no-store', ...options.headers };
  if (!options.noBearer) headers.authorization = options.bearer || 'Bearer ' + token(keys);
  if (options.noProof) delete headers['x-proof'];
  if (body !== undefined) headers['content-type'] = 'application/json';
  return { url, method, headers, body: body === undefined ? undefined : options.rawBody ? body : JSON.stringify(body) };
}
async function read(response) {
  if (!response.body) return '';
  const reader = response.body.getReader(), chunks = []; let length = 0;
  try { for (;;) { const r = await reader.read(); if (r.done) break; length += r.value.length;
    if (length > 4096) throw Error('Response bound exceeded'); chunks.push(Buffer.from(r.value)); } }
  finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString('utf8');
}
async function perform(req) {
  const response = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body,
    redirect: 'error', signal: AbortSignal.timeout(15000) });
  return { status: response.status, body: await read(response) };
}
async function check(results, id, req, expectedStatus, expectedBody) {
  const start = performance.now();
  try {
    const actual = await perform(req);
    if (actual.status !== expectedStatus || actual.body !== (typeof expectedBody === 'string' ? expectedBody : JSON.stringify(expectedBody))) {
      results.push({ id, status: 'failed', expectedStatus, httpStatus: actual.status, responseSha256: hash(actual.body) });
      throw Error(id + ': response mismatch');
    }
    results.push({ id, status: 'passed', httpStatus: actual.status, elapsedMs: Math.round(performance.now() - start) });
  } catch (error) {
    if (results.at(-1)?.id !== id) results.push({ id, status: 'failed', reason: 'HTTP transport or response bound' });
    throw Error(id + ': proof failed');
  }
}
async function controls(id, base, keys, results) {
  const body = id === 'schema' ? { issued: 42 } : undefined;
  const req = options => request(base, '/', keys, body, { control: true, method: 'POST', ...options });
  const expected = id === 'baseline' ? 'reader' : id === 'mac' ? 'valid' : '42';
  await check(results, id + '/valid', req(), 200, expected);
  await check(results, id + '/invalid-signature', req({ bearer: 'Bearer malformed' }), 401, 'denied');
  if (id === 'mac') await check(results, id + '/invalid-mac', req({ badProof: true }), 200, 'invalid-authenticator');
  if (id === 'schema') await check(results, id + '/invalid-schema', request(base, '/', keys, { issued: 'wrong' }, { method: 'POST' }), 401, 'denied');
  await check(results, id + '/healthy-after-failure', req(), 200, expected);
}
// Cancel a real socket with an incomplete JSON request body. This proves client
// disconnect/recovery and absence of a committed command, not guest internals.
async function disconnect(req) {
  const url = new URL(req.url), transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    let sent = false, settled = false;
    const timer = setTimeout(() => finish(Error('Disconnect setup timed out')), 10000);
    const outgoing = transport.request(url, { method: 'POST', agent: false, headers: { ...req.headers, 'content-length': '4096', connection: 'close' } });
    function finish(error) { if (settled) return; settled = true; clearTimeout(timer); outgoing.destroy(); error ? reject(error) : resolve({ bytesWritten: Buffer.byteLength(req.body), declaredBytes: 4096 }); }
    outgoing.on('error', () => { if (!sent) finish(Error('Socket failed before write')); });
    outgoing.on('response', response => { response.resume(); finish(Error('Response completed before cancellation')); });
    outgoing.on('socket', socket => {
      const event = url.protocol === 'https:' ? 'secureConnect' : 'connect';
      socket.once(event, () => { outgoing.write(req.body, () => { sent = true; setTimeout(() => finish(), 150); }); });
    });
  });
}
async function loseAcknowledgement(req) {
  let calls = 0, upstream;
  const relay = http.createServer(async (incoming, outgoing) => {
    calls++;
    try { upstream = await perform(req); } catch { upstream = { status: 0 }; }
    outgoing.destroy();
  });
  await new Promise(r => relay.listen(0, '127.0.0.1', r));
  let failed = false;
  try {
    await fetch(`http://127.0.0.1:${relay.address().port}/`, { method: 'POST', body: 'proof', signal: AbortSignal.timeout(20000) });
  } catch { failed = true; }
  finally { relay.closeAllConnections(); await new Promise(r => relay.close(r)); }
  assert(failed && calls === 1 && upstream?.status === 202, 'Controlled response loss did not follow one accepted command');
  return { originRequests: calls, acceptedBeforeClientReset: true };
}
async function consumer(base, keys, results) {
  const req = (route, body, options) => request(base, route, keys, body, options);
  const command = { id: 'item', value: 'payload' };
  const denied = [
    ['missing-proof', { noProof: true }, 403, 'proof denied'], ['bad-proof', { badProof: true }, 403, 'proof denied'],
    ['expired-proof', { issued: Date.now() - 120000 }, 403, 'stale proof'], ['future-proof', { issued: Date.now() + 120000 }, 403, 'stale proof'],
    ['wrong-target', { signedUrl: new URL('/other', base).href }, 403, 'proof denied'], ['wrong-method', { signedMethod: 'DELETE' }, 403, 'proof denied'],
    ['wrong-scope', { scope: 'worker' }, 403, 'proof denied'], ['missing-bearer', { noBearer: true }, 401, 'denied'],
    ['invalid-bearer', { bearer: 'Bearer malformed' }, 401, 'denied'], ['wrong-user', { bearer: 'Bearer ' + token(keys, 'other') }, 403, 'user denied'],
    ['expired-bearer', { bearer: 'Bearer ' + token(keys, 'reader', true) }, 401, 'denied']
  ];
  for (const [id, options, status, body] of denied) {
    const key = 'denied-' + id;
    await check(results, 'consumer/' + id, req('/api/command', { id: key, value: 'never' }, options), status, body);
    await check(results, 'consumer/' + id + '/no-commit', req('/api/check', undefined, { headers: { 'x-command-id': key } }), 404, 'missing');
  }
  await check(results, 'consumer/invalid-schema', req('/api/command', { id: 'schema-denied', value: 7 }), 401, 'denied');
  await check(results, 'consumer/invalid-schema/no-commit', req('/api/check', undefined, { headers: { 'x-command-id': 'schema-denied' } }), 404, 'missing');
  await check(results, 'consumer/asset-direct', req('/static/index.html', undefined, { noProof: true }), 403, 'proof denied');
  await check(results, 'consumer/asset-get', req('/static/index.html', undefined, { noBearer: true }), 200, asset);
  await check(results, 'consumer/asset-head', req('/static/index.html', undefined, { method: 'HEAD', noBearer: true }), 200, '');
  await check(results, 'consumer/accepted', req('/api/command', command), 202, { status: 'accepted' });
  await check(results, 'consumer/exact-replay', req('/api/command', command), 200, { status: 'replayed' });
  await check(results, 'consumer/changed-replay', req('/api/command', { ...command, value: 'changed' }), 409, { status: 'conflict' });
  await check(results, 'consumer/value-preserved', req('/api/check'), 200, 'payload');
  await check(results, 'consumer/view-before-worker', req('/api/view'), 404, 'pending');
  await check(results, 'consumer/worker-direct', req('/worker', { id: 'item' }, { noProof: true }), 403, 'proof denied');
  await check(results, 'consumer/worker-wrong-scope', req('/worker', { id: 'item' }, { scope: 'ingress' }), 403, 'proof denied');
  await check(results, 'consumer/worker', req('/worker', { id: 'item' }, { noBearer: true }), 202, { status: 'projected' });
  await check(results, 'consumer/worker-replay', req('/worker', { id: 'item' }, { noBearer: true }), 200, { status: 'replayed' });
  await check(results, 'consumer/view', req('/api/view'), 200, { value: 'payload', prefix: 'qualified' });
  const lost = { id: 'lost-response', value: 'once' };
  const loss = await loseAcknowledgement(req('/api/command', lost));
  results.push({ id: 'consumer/lost-client-ack', status: 'passed', ...loss, scope: 'Client response loss after observed 202; not a KV hostcall fault' });
  await check(results, 'consumer/lost-client-ack/replay', req('/api/command', lost), 200, { status: 'replayed' });
  await check(results, 'consumer/lost-client-ack/conflict', req('/api/command', { ...lost, value: 'changed' }), 409, { status: 'conflict' });
  await check(results, 'consumer/lost-client-ack/preserved', req('/api/check', undefined, { headers: { 'x-command-id': lost.id } }), 200, lost.value);
  const partial = req('/api/command', '{"id":"cancelled","value":"unfinished', { rawBody: true });
  const cancelled = await disconnect(partial);
  results.push({ id: 'consumer/socket-disconnect', status: 'passed', ...cancelled, scope: 'Client wrote partial body then destroyed socket; host cancellation internals unobserved' });
  await check(results, 'consumer/disconnect/no-commit', req('/api/check', undefined, { headers: { 'x-command-id': 'cancelled' } }), 404, 'missing');
  await check(results, 'consumer/healthy-after-disconnect', req('/api/command', { id: 'after-cancel', value: 'healthy' }), 202, { status: 'accepted' });
  await check(results, 'consumer/asset-after-disconnect', req('/static/index.html', undefined, { noBearer: true }), 200, asset);
}
module.exports = { token, request, controls, consumer, check };
