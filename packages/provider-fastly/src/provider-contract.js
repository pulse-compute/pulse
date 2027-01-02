'use strict';

const canonical = require('@pulse-compute/wasm-contracts/provider/canonical-provider');
const packageManifest = require('../package.json');

const FASTLY_PROVIDER_DESCRIPTOR = canonical.normalizeDescriptor({
  id: 'fastly',
  package: '@pulse-compute/provider-fastly',
  providerVersion: packageManifest.version,
  runtime: 'pulse.canonical-fastly-runtime.v2',
  buildTarget: 'fastly-compute',
  deployable: true,
  localExecution: true,
  capabilities: [
    'host.extension', 'request', 'fastly.execution', 'fastly.geo', 'fastly.device', 'request.body.forward', 'response.json', 'response.text', 'response.custom', 'fetch',
    'time.wall-clock', 'crypto.signMacText', 'crypto.randomHandle', 'crypto.verifyMacText', 'crypto.digestText', 'config.get', 'secret.get', 'kv.get', 'kv.put', 'kv.getBytes', 'kv.getVersioned', 'kv.insertIfAbsent', 'kv.insertIfAbsentExpiring', 'kv.putExpiring', 'kv.compareAndSwap', 'kv.list', 'kv.delete', 'assets.lookup',
    'grip.channel', 'grip.hold', 'grip.publish', 'grip.broadcast', 'jwt.verify', 'jwt.sign',
    'opaque.pass-through', 's3.head', 's3.getText', 's3.putText', 's3.getBody', 's3.list', 's3.delete', 's3.putBody', 's3.copyObject', 's3.readPrefix', 's3.signUpload'
  ],
  lowering: {
    'host.extension': 'fastly.native.terminal-request-backend.v1',
    request: 'fastly.compute.request',
    'fastly.execution': 'fastly.compute.execution.v1',
    'fastly.geo': 'fastly.compute.geo.v1',
    'fastly.device': 'fastly.compute.device.v1',
    'request.body.forward': 'fastly.native.body-forwarding',
    'response.json': 'fastly.compute.response.json',
    'response.text': 'fastly.compute.response.text',
    'response.custom': 'fastly.compute.response.custom',
    fetch: 'fastly.backend.fetch',
    'time.wall-clock': 'wasi.clock_time_get.realtime',
    'crypto.signMacText': 'pulse.crypto.guest-source.hmac-sha256',
    'crypto.randomHandle': 'wasi.random_get',
    'crypto.verifyMacText': 'pulse.crypto.guest-source.hs256',
    'crypto.digestText': 'pulse.crypto.guest-source.sha256',
    'config.get': 'fastly.config-store.get',
    'secret.get': 'fastly.secret-store.get',
    'kv.get': 'fastly.kv-store.get',
    'kv.put': 'fastly.kv-store.put',
    'kv.list': 'fastly.native.kv-store.list',
    'kv.delete': 'fastly.native.kv-store.delete',
    'kv.getBytes': 'fastly.native.kv-store.getBytes',
    'kv.getVersioned': 'fastly.native.kv-store.getVersioned',
    'kv.insertIfAbsent': 'fastly.native.kv-store.insertIfAbsent',
    'kv.insertIfAbsentExpiring': 'fastly.native.kv-store.insertIfAbsentExpiring',
    'kv.putExpiring': 'fastly.native.kv-store.putExpiring',
    'kv.compareAndSwap': 'fastly.native.kv-store.compareAndSwap',
    'assets.lookup': 'fastly.kv-store.assets.lookup',
    'grip.channel': 'fastly.fanout.channel',
    'grip.hold': 'fastly.fanout.hold',
    'grip.publish': 'fastly.fanout.publish',
    'grip.broadcast': 'fastly.grip.publish-control',
    'jwt.verify': 'fastly.native.jwt.verify',
    'jwt.sign': 'fastly.native.jwt.sign',
    's3.head': 'fastly.native.s3.head',
    's3.getText': 'fastly.native.s3.getText',
    's3.getBody': 'fastly.native.s3.getBody',
    's3.copyObject': 'fastly.native.s3.copyObject',
    's3.readPrefix': 'fastly.native.s3.readPrefix',
    's3.signUpload': 'fastly.native.s3.signUpload',
    's3.list': 'fastly.native.s3.list', 's3.delete': 'fastly.native.s3.delete', 's3.putBody': 'fastly.native.s3.putBody',
    's3.putText': 'fastly.native.s3.putText',
    'opaque.pass-through': 'fastly.response-body.stream'
  }
});

function validateStaticBackendBindings(metadata = {}, bindings = {}) {
  if (bindings.dynamicBackends === true) return;
  const configured = bindings.backends && typeof bindings.backends === 'object' ? bindings.backends : {};
  for (const operation of metadata.providerOperations || []) {
    if (!operation || operation.kind !== 'fetch') continue;
    const origin = operation.resource && operation.resource.origin;
    if (!origin || configured[origin]) continue;
    const error = new Error(`No Fastly backend binding is configured for ${origin}.`);
    error.name = 'CanonicalProviderContractError';
    error.code = 'PULSE_FASTLY_BACKEND_REQUIRED';
    error.detail = Object.freeze({ origin, effectId: operation.id, dynamicBackends: false });
    throw error;
  }
}

function createFastlyLoweringPlan(metadata, bindings = {}, options = {}) {
  const forwarding = require('./toolchain/body-forwarding.js').normalizeBodyForwarding(options.bodyForwarding, options.maxDurationMs);
  const descriptor = forwarding ? FASTLY_PROVIDER_DESCRIPTOR : {...FASTLY_PROVIDER_DESCRIPTOR, capabilities: FASTLY_PROVIDER_DESCRIPTOR.capabilities.filter(id => id !== 'request.body.forward')};
  require('./toolchain/s3.js').resolveFastlyS3(metadata.providerOperations || [], bindings.s3);
  validateStaticBackendBindings(metadata, bindings);
  return canonical.createProviderLoweringPlan(metadata, descriptor, {
    ...bindings,
    grip: bindings.grip || 'fastly-fanout'
  });
}

function assertFastlySupports(metadata) {
  return canonical.assertProviderSupports(metadata, FASTLY_PROVIDER_DESCRIPTOR);
}

module.exports = Object.freeze({
  FASTLY_PROVIDER_DESCRIPTOR,
  createFastlyLoweringPlan,
  validateStaticBackendBindings,
  assertFastlySupports
});
