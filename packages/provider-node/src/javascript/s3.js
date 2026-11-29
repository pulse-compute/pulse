'use strict';
const { bindJavascriptDigestMac } = require('@pulse-compute/crypto/provider');
const { normalizeNodeS3 } = require('../config/s3.js');
const { readS3 } = require('../runtime/s3-reader.js');

function createNodeJavascriptS3(options, secretLookup) {
  const s3 = normalizeNodeS3(options.s3 || options.bindings && options.bindings.s3);
  return async (effect, execution = {}) => {
    // This provider target explicitly selects Crypto's Web Crypto realization.
    // Native execution supplies its own Wasm exports to the same Node transport.
    let selected;
    try { selected = bindJavascriptDigestMac(['SHA-256', 'HMAC-SHA256']); }
    catch { selected = null; }
    const result = await readS3(effect, {
      s3, incomingBody: options.incomingBody, liveFetch: options.liveFetch, signal: execution.signal, responseSignal: options.signal, requestBudget: execution.requestBudget, registerRedactionValue: execution.registerRedactionValue,
      fetchImplementation: options.s3FetchImplementation || options.fetchImplementation, cryptoTarget: 'javascript',
      cryptoVerifier: selected, cryptoRealization: selected && selected.realization
    }, (name) => secretLookup(name, execution));
    return effect.operation === 'getBody' ? require('@pulse-compute/runtime/host').markOpaqueResponse(result) : result;
  };
}
module.exports = { createNodeJavascriptS3 };
