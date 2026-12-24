'use strict';
const { createPackageRuntime } = require('@pulse-compute/runtime/package');
const { S3_PACKAGE, S3_CONTRACT_ID, S3_OPERATIONS, S3_LIMITS } = require('@pulse-compute/wasm-contracts/s3/contracts');
const { normalizeResult, normalizePutOptions, normalizePutTextOptions } = require('./provider.js');
const { normalizeBodyOptions } = require('./body.js');
const runtime = createPackageRuntime({ package: S3_PACKAGE, contractId: S3_CONTRACT_ID, providerKind: 's3', operations: S3_OPERATIONS });
exports.s3 = Object.freeze({
  copyObject(ctx, binding, key, options) {
    return runtime.effect(ctx, 'copyObject', { binding, key, options }, result => normalizeResult('copyObject', result));
  },
  readPrefix(ctx, binding, key, options) {
    return runtime.effect(ctx, 'readPrefix', { binding, key, options }, result => normalizeResult('readPrefix', result));
  },
  signUpload(ctx, binding, key, options) {
    return runtime.effect(ctx, 'signUpload', { binding, key, options }, result => normalizeResult('signUpload', result));
  },
  list(ctx, binding, options = {}) { return runtime.effect(ctx, 'list', { binding, options }, result => normalizeResult('list', result)); },
  delete(ctx, binding, key) { return runtime.effect(ctx, 'delete', { binding, key }, result => normalizeResult('delete', result)); },
  getBody(ctx, binding, key, options) {
    return runtime.effect(ctx, 'getBody', { binding, key, ...normalizeBodyOptions(options) }, result => {
      if (!(result instanceof Response)) throw new TypeError('S3 getBody requires an opaque provider Response.');
      return result;
    });
  },
  head(ctx, binding, key) { return runtime.effect(ctx, 'head', { binding, key }, (result) => normalizeResult('head', result)); },
  getText(ctx, binding, key) { return runtime.effect(ctx, 'getText', { binding, key }, (result) => normalizeResult('getText', result)); },
  putBody(ctx, binding, key, body, options) {
    const { contentType } = normalizePutOptions(options, 'application/octet-stream');
    return runtime.effect(ctx, 'putBody', { binding, key, contentType },
      result => normalizeResult('putBody', result), body);
  },
  putText(ctx, binding, key, text, options) {
    // Retain an over-limit sentinel without copying an unbounded string into
    // the effect envelope. Providers reject it before encoding or dispatch.
    const boundedText = typeof text === 'string' ? text.slice(0, S3_LIMITS.textBytes + 1) : null;
    return runtime.effect(ctx, 'putText', { binding, key, text: boundedText, ...normalizePutTextOptions(options) }, (result) => normalizeResult('putText', result));
  }
});
