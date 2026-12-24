'use strict';

const NODE_JWT_VERIFY_CAPABILITY = 'jwt.verify';

const NODE_CANONICAL_PROVIDER_CAPABILITIES = Object.freeze([
  's3.head', 's3.getText', 's3.putText', 's3.getBody', 's3.list', 's3.delete', 's3.putBody', 's3.copyObject', 's3.readPrefix', 's3.signUpload',
  'request',
  'package.invoke',
  'request.body.forward',
  'response.output',
  'request.body.transform',
  'response.json',
  'response.text',
  'response.custom',
  'fetch',
  'time.wall-clock',
  'crypto.signMacText', 'crypto.randomHandle', 'crypto.verifyMacText',
  'crypto.digestText',
  'config.get',
  'secret.get',
  'kv.get',
  'kv.put',
  'kv.getVersioned', 'kv.insertIfAbsent', 'kv.insertIfAbsentExpiring', 'kv.putExpiring', 'kv.compareAndSwap', 'kv.list', 'kv.delete',
  'event.ingress',
  'event.emit',
  'assets.lookup',
  'grip.broadcast',
  NODE_JWT_VERIFY_CAPABILITY,
  'jwt.sign',
  'opaque.pass-through'
]);

const NODE_CANONICAL_PROVIDER_LOWERING = Object.freeze({
  request: 'node.http.request',
  'package.invoke': 'node.package.wasm.v1',
  'request.body.forward': 'node.http.incoming-request-v1',
  'response.json': 'node.http.response.json',
  'response.text': 'node.http.response.text',
  'response.custom': 'node.http.response.custom',
  'request.body.transform': 'node.http.bounded-text-transform-v1',
  'response.output': 'node.http.generated-output-v1',
  fetch: 'node.fetch.dispatch',
  'time.wall-clock': 'node.runtime.time.now',
  'crypto.signMacText': 'node.crypto.sign-mac-text',
  'crypto.randomHandle': 'node.crypto.random',
  'crypto.verifyMacText': 'node.crypto.verify-mac-text',
  'crypto.digestText': 'node.crypto.digest-text',
  'config.get': 'node.runtime.config.get',
  'secret.get': 'node.runtime.secret.get',
  'kv.get': 'node.runtime.kv.get',
  'kv.put': 'node.runtime.kv.put',
  'kv.list': 'node.runtime.kv.list',
    'kv.delete': 'node.runtime.kv.delete',
    'kv.getVersioned': 'node.runtime.kv.getVersioned',
  'kv.insertIfAbsent': 'node.runtime.kv.insertIfAbsent',
  'kv.insertIfAbsentExpiring': 'node.runtime.kv.insertIfAbsentExpiring',
  'kv.putExpiring': 'node.runtime.kv.putExpiring',
  'kv.compareAndSwap': 'node.runtime.kv.compareAndSwap',
  'event.ingress': 'node.event.reference.ingress',
  'event.emit': 'node.event.reference.accept',
  's3.head': 'node.native.s3.head',
  's3.getText': 'node.native.s3.getText',
  's3.putText': 'node.native.s3.putText',
  's3.getBody': 'node.s3.opaque-body',
  's3.copyObject': 'node.s3.copyObject',
  's3.readPrefix': 'node.s3.readPrefix',
  's3.signUpload': 'node.s3.signUpload',
  's3.list': 'node.s3.list', 's3.delete': 'node.s3.delete', 's3.putBody': 'node.s3.putBody',
  'assets.lookup': 'node.runtime.assets.lookup',
  'grip.broadcast': 'node.http.grip.publish',
  [NODE_JWT_VERIFY_CAPABILITY]: 'node.native.jwt.verify',
  'jwt.sign': 'node.native.jwt.sign',
  'opaque.pass-through': 'node.http.response.stream'
});

const NODE_NATIVE_TARGET_CAPABILITIES = Object.freeze([
  'package.invoke',
  's3.head', 's3.getText', 's3.putText', 's3.getBody', 's3.list', 's3.delete', 's3.putBody', 's3.copyObject', 's3.readPrefix', 's3.signUpload',
  NODE_JWT_VERIFY_CAPABILITY,
  'jwt.sign',
  'jwt.verify.hs256',
  'jwt.verify.es256',
  'jwt.verify.rs256',
  'secret.get',
  'event.ingress',
  'event.emit',
  'time.wall-clock',
  'crypto.signMacText', 'crypto.randomHandle', 'crypto.verifyMacText',
  'crypto.digestText'
]);

module.exports = Object.freeze({
  NODE_JWT_VERIFY_CAPABILITY,
  NODE_CANONICAL_PROVIDER_CAPABILITIES,
  NODE_CANONICAL_PROVIDER_LOWERING,
  NODE_NATIVE_TARGET_CAPABILITIES
});
