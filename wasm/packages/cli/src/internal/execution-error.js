'use strict';
const { describeDiagnostic, decorateDiagnostic } = require('../diagnostics.js');

function secretTokens(secrets) {
  return [...new Set(Object.values(secrets || {})
    .filter((value) => typeof value === 'string' && value.length > 0))]
    .sort((left, right) => right.length - left.length);
}

function redactString(value, tokens) {
  const text = String(value);
  if (!tokens.length) return text;
  let output = '';
  let end = 0;
  // Match only the input. Overlaps extend the current mask, adjacent values get their own.
  for (let i = 0; i < text.length; i++) {
    for (const token of tokens) {
      if (!token || i + token.length <= end || !text.startsWith(token, i)) continue;
      if (i >= end) output += text.slice(end, i) + '<redacted>';
      end = i + token.length;
    }
  }
  return output + text.slice(end);
}

function redactValue(value, tokens, seen = new WeakSet()) {
  if (typeof value === 'string') return redactString(value, tokens);
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Buffer.isBuffer(value)) return '<binary>';
  if (seen.has(value)) return '<circular>';
  seen.add(value);
  if (Array.isArray(value)) return value.map((entry) => redactValue(entry, tokens, seen));
  const out = {};
  for (const [key, entry] of Object.entries(value)) out[key] = redactValue(entry, tokens, seen);
  return out;
}

function errorSummary(error, secrets, root) {
  const tokens = secretTokens(secrets);
  const assertion = require('./harness-assertion').summary(error, tokens, redactString);
  if (assertion) {
    const descriptor = describeDiagnostic('PULSE_TEST_ASSERTION');
    return Object.freeze({ name: 'AssertionError', code: descriptor.code, title: descriptor.title,
      summary: descriptor.summary, category: descriptor.category, message: 'Harness expectation did not match the observed result.',
      remediation: descriptor.remediation, stability: descriptor.stability, scope: descriptor.scope,
      docs: descriptor.docs, detail: Object.freeze(assertion) });
  }
  const host = require('./host-diagnostic');
  const hostFailure = host.isHost(error) || error?.diagnostics?.some(host.isHost);
  const code = error && error.code ? String(error.code) : undefined;
  const descriptor = describeDiagnostic(code);
  const diagnostics = error && Array.isArray(error.diagnostics)
    ? Object.freeze(redactValue(error.diagnostics.map(entry => hostFailure ? host.project(entry, describeDiagnostic(entry.code), root) : entry), tokens)
      .map((entry) => decorateDiagnostic(entry, root)))
    : undefined;
  return Object.freeze({
    name: hostFailure ? 'Error' : error && error.name ? String(error.name) : 'Error',
    code,
    title: descriptor.title,
    summary: descriptor.summary,
    category: descriptor.category,
    message: redactString(hostFailure ? descriptor.summary : error && error.message ? error.message : String(error), tokens),
    remediation: descriptor.remediation,
    stability: descriptor.stability,
    scope: descriptor.scope,
    docs: descriptor.docs,
    detail: hostFailure ? Object.freeze(redactValue(host.project(error, descriptor, root).detail, tokens)) : error && error.detail ? Object.freeze(redactValue(error.detail, tokens)) : undefined,
    diagnostics,
    execution: !hostFailure && error && error.execution ? Object.freeze(redactValue({
      executionId: error.execution.executionId,
      resolutionOrder: error.execution.resolutionOrder,
      continuations: error.execution.continuations
    }, tokens)) : undefined
  });
}

module.exports = { errorSummary, secretTokens, redactValue };
