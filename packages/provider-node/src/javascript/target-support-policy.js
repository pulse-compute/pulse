'use strict';

const {
  isJavascriptCoreCapability
} = require('@pulse-compute/wasm-contracts/project/javascript-core-capabilities');

function decision(id, status, reasonId, owner, required = true) {
  return Object.freeze({ id, status, required, reasonId, owner });
}

function classifyNodeJavascriptCapability(id, options = {}) {
  const capability = String(id);
  if (capability === 'request.body.transform') return decision(capability, options.bodyTransform ? 'eligible' : 'blocked', options.bodyTransform ? 'node-body-transform-experimental' : 'node-body-transform-not-configured', 'provider-node');
  if (capability === 'response.output') return decision(capability, options.generatedOutput ? 'eligible' : 'blocked', options.generatedOutput ? 'node-generated-output-experimental' : 'node-generated-output-not-configured', 'provider-node');
  if (capability === 'request.body.forward' || capability === 'req.body') return decision(capability,
    options.bodyForwarding ? 'eligible' : 'blocked', options.bodyForwarding ? 'node-incoming-body-forwarding' : 'node-incoming-body-forwarding-not-configured', 'provider-node');
  if (capability === 'package.invoke') return decision(capability, 'eligible', 'node-package-wasm-v1', 'provider-node');
  if (capability === 'crypto.randomHandle') return decision(capability, 'eligible', 'node-javascript-random-handle', 'provider-node');
  if (capability === 'crypto.signMacText') return decision(capability, 'eligible', 'node-javascript-hmac-sha256-runtime-builtin', 'provider-node');
  if (capability === 'crypto.verifyMacText') return decision(capability, 'eligible', 'node-javascript-crypto-hs256-runtime-builtin', 'provider-node');
  if (capability === 'crypto.digestText') return decision(capability, 'eligible', 'node-javascript-crypto-sha256-runtime-builtin', 'provider-node');
  if (['s3.head', 's3.getText', 's3.putText', 's3.getBody', 's3.list', 's3.delete', 's3.putBody', 's3.copyObject', 's3.readPrefix', 's3.signUpload'].includes(capability)) return decision(capability, 'eligible', 'node-s3-bounded-origin-transport', 'provider-node');
  if (isJavascriptCoreCapability(capability)) {
    return decision(capability, 'eligible', 'node-router-context-parity', 'provider-node');
  }
  if (capability === 'logging' || capability === 'log' || capability.startsWith('log.')) {
    return decision(capability, 'eligible', 'javascript-logging-runtime', 'runtime');
  }
  if (capability === 'request.json' || capability === 'req.json' || capability.startsWith('request.body') || capability.startsWith('req.body')) {
    return decision(capability, 'eligible', 'javascript-request-body-realization', 'runtime');
  }
  if (
    capability === 'fetch'
    || capability.startsWith('fetch.')
    || capability === 'backend-fetch'
    || capability === 'body'
    || capability === 'headers'
    || capability === 'json'
    || capability === 'opaque.pass-through'
    || capability === 'result'
    || capability.startsWith('result.')
  ) {
    return decision(capability, 'eligible', 'javascript-fetch-projection-realization', 'runtime');
  }
  if (capability === 'clock' || capability === 'timer') {
    return decision(capability, 'pending', 'javascript-clock-timer-realization-pending', 'runtime');
  }
  if (capability === 'time.wall-clock') {
    return decision(capability, 'eligible', 'node-provider-wall-clock-authority', 'provider-node');
  }
  if (
    capability === 'jwt.sign'
    || capability === 'jwt.verify'
    || capability === 'jwt.verify.hs256'
    || capability === 'jwt.verify.es256'
    || capability === 'jwt.verify.rs256'
  ) {
    return decision(capability, 'eligible', 'node-javascript-jwt-crypto-runtime-builtin', 'provider-node');
  }
  if (capability.startsWith('jwt.verify.')) {
    return decision(capability, 'blocked', 'jwt-crypto-realization-unavailable', 'crypto');
  }
  if (capability === 'config.get' || capability === 'secret.get' || capability === 'kv' || capability.startsWith('kv.')) {
    return options.bindingsRedaction === true
      ? decision(capability, 'eligible', 'javascript-binding-redaction-implemented', 'provider-node')
      : decision(capability, 'pending', 'javascript-binding-effect-pending', 'provider-node');
  }
  if (capability === 'assets' || capability.startsWith('assets.')) {
    return decision(capability, 'eligible', 'assets-javascript-realization', 'assets');
  }
  if (capability.startsWith('schema.')) {
    return decision(capability, 'eligible', 'javascript-schema-validation-policy', 'schema-json');
  }
  if (capability === 'event.ingress') {
    return decision(capability, 'eligible', 'node-event-reference-ingress', 'provider-node');
  }
  if (capability === 'event.emit') {
    return decision(capability, 'eligible', 'node-event-reference-acceptance', 'provider-node');
  }
  if (capability === 'broadcaster' || capability === 'channel' || capability === 'grip' || capability.startsWith('grip.')) {
    return options.gripRealized === true
      ? decision(capability, 'eligible', 'grip-realization-implemented', 'grip')
      : decision(capability, 'pending', 'grip-javascript-readiness-pending', 'grip');
  }
  return decision(capability, 'blocked', 'unknown-javascript-capability-fail-closed', 'compiler');
}

function classifyNodeJavascriptProviderRequirement(id, compilerCapabilities, options = {}) {
  const requirement = String(id);
  // Package contracts name provider responsibilities, separately from the
  // individual compiler capabilities they may exercise. Keep this list exact:
  // admitting a responsibility does not admit unknown effects or capabilities.
  if (requirement === 'effect-execution') return decision(requirement, 'eligible', 'javascript-effect-adapter', 'runtime');
  if (requirement === 'logging') return classifyNodeJavascriptCapability(requirement, options);
  if (requirement === 'response-transport') return decision(requirement, 'eligible', 'node-response-ownership', 'provider-node');
  if (requirement === 'request.deadline') return decision(requirement, 'eligible', 'node-provider-request-deadline', 'provider-node');
  if (requirement === 'request.body.transform') return classifyNodeJavascriptCapability(requirement, options);
  if (requirement === 'response.output') return classifyNodeJavascriptCapability(requirement, options);
  if (requirement === 'request.body.forward') return classifyNodeJavascriptCapability(requirement, options);
  if (requirement === 'package.invoke') return decision(requirement, 'eligible', 'node-package-wasm-v1', 'provider-node');
  if (requirement === 'crypto.randomHandle') return decision(requirement, 'eligible', 'node-javascript-random-handle', 'provider-node');
  if (requirement === 'crypto.signMacText') return decision(requirement, 'eligible', 'node-javascript-hmac-sha256-runtime-builtin', 'provider-node');
  if (requirement === 'crypto.verifyMacText') return decision(requirement, 'eligible', 'node-javascript-crypto-hs256-runtime-builtin', 'provider-node');
  if (requirement === 'crypto.digestText') return decision(requirement, 'eligible', 'node-javascript-crypto-sha256-runtime-builtin', 'provider-node');
  if (['s3.head', 's3.getText', 's3.putText', 's3.getBody', 's3.list', 's3.delete', 's3.putBody', 's3.copyObject', 's3.readPrefix', 's3.signUpload'].includes(requirement)) return decision(requirement, 'eligible', 'node-s3-bounded-origin-transport', 'provider-node');
  if (requirement === 'request') {
    const bodyRequired = compilerCapabilities.some((entry) => entry === 'request.json' || entry.startsWith('request.body'));
    return bodyRequired
      ? decision(requirement, 'eligible', 'javascript-request-body-realization', 'runtime')
      : decision(requirement, 'eligible', 'node-request-adapter-and-body-text', 'provider-node');
  }
  if (['response.json', 'response.text', 'response.custom'].includes(requirement)) {
    return decision(requirement, 'eligible', 'node-response-ownership', 'provider-node');
  }
  if (requirement === 'fetch' || requirement === 'opaque.pass-through' || ['body', 'headers', 'result'].includes(requirement)) {
    return decision(requirement, 'eligible', 'javascript-fetch-projection-realization', 'runtime');
  }
  if (['config.get', 'secret.get', 'kv.get', 'kv.put', 'kv.getVersioned', 'kv.insertIfAbsent', 'kv.insertIfAbsentExpiring', 'kv.putExpiring', 'kv.compareAndSwap', 'kv.list', 'kv.delete'].includes(requirement)) {
    return options.bindingsRedaction === true
      ? decision(requirement, 'eligible', 'javascript-binding-redaction-implemented', 'provider-node')
      : decision(requirement, 'pending', 'javascript-binding-effect-pending', 'provider-node');
  }
  if (requirement === 'assets' || requirement.startsWith('assets.')) {
    return decision(requirement, 'eligible', 'assets-javascript-realization', 'assets');
  }
  if (requirement === 'clock') {
    return decision(requirement, 'pending', 'javascript-clock-timer-realization-pending', 'runtime');
  }
  if (requirement === 'time.wall-clock') {
    return decision(requirement, 'eligible', 'node-provider-wall-clock-authority', 'provider-node');
  }
  if (
    requirement === 'jwt.sign'
    || requirement === 'jwt.verify'
    || requirement === 'jwt.verify.hs256'
    || requirement === 'jwt.verify.es256'
    || requirement === 'jwt.verify.rs256'
  ) {
    return decision(requirement, 'eligible', 'node-javascript-jwt-crypto-runtime-builtin', 'provider-node');
  }
  if (requirement.startsWith('jwt.verify.')) {
    return decision(requirement, 'blocked', 'jwt-crypto-realization-unavailable', 'crypto');
  }
  if (requirement.startsWith('schema.')) {
    return decision(requirement, 'eligible', 'javascript-schema-validation-policy', 'schema-json');
  }
  if (requirement === 'event.ingress') {
    return decision(requirement, 'eligible', 'node-event-reference-ingress', 'provider-node');
  }
  if (requirement === 'event.emit') {
    return decision(requirement, 'eligible', 'node-event-reference-acceptance', 'provider-node');
  }
  if (['broadcaster', 'channel'].includes(requirement) || requirement === 'grip' || requirement.startsWith('grip.')) {
    return options.gripRealized === true
      ? decision(requirement, 'eligible', 'grip-realization-implemented', 'grip')
      : decision(requirement, 'pending', 'grip-javascript-readiness-pending', 'grip');
  }
  return decision(requirement, 'blocked', 'unknown-provider-requirement-fail-closed', 'compiler');
}

module.exports = Object.freeze({
  classifyNodeJavascriptCapability,
  classifyNodeJavascriptProviderRequirement
});
