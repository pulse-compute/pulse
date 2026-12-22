'use strict';

const sensitiveKey = /(?:secret|credential|private|token|raw|buffer|payload|contents?|environment)/i;
const sensitiveEnvironmentName = /(?:secret|token|key|credential|password|passphrase|authorization|cookie)/i;
const pemBlock = /-----BEGIN [^-]*(?:PRIVATE|SECRET|ENCRYPTED)[^-]*-----[\s\S]*?-----END [^-]*-----/gi;
const authorizationValue = /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const credentialAssignment = /\b(?:secret|token|password|passphrase|credential|private[_-]?key)\s*[=:]\s*[^\s,;]+/gi;

function sensitiveValues() {
  return Object.entries(process.env)
    .filter(([name, value]) => sensitiveEnvironmentName.test(name) && typeof value === 'string' && value.length >= 4)
    .map(([, value]) => value)
    .sort((left, right) => right.length - left.length);
}

function safeString(value, secrets = sensitiveValues()) {
  const text = String(value);
  // Keep one pending match per pattern. All rules see the same original input,
  // never another rule's replacement marker. Typed markers win ties.
  const patterns = [
    [pemBlock, '<redacted-private-material>'],
    [authorizationValue, '<redacted-authorization>'],
    [credentialAssignment, '<redacted-credential>']
  ].map(([pattern, marker]) => {
    const matches = text.matchAll(pattern);
    return { marker, matches, next: matches.next().value };
  });
  let output = '';
  let end = 0;
  for (let i = 0; i < text.length && output.length < 2048; i++) {
    let until = end;
    let marker;
    for (const rule of patterns) {
      if (rule.next?.index !== i) continue;
      marker ??= rule.marker;
      until = Math.max(until, i + rule.next[0].length);
      rule.next = rule.matches.next().value;
    }
    for (const secret of secrets) {
      if (i + secret.length > until && text.startsWith(secret, i)) until = i + secret.length;
    }
    // A match starting inside an earlier one may extend its covered range.
    if (i >= end) output += until > i ? marker ?? '<redacted-environment-value>' : text[i];
    end = until;
  }
  return output.slice(0, 2048);
}

function safeDetails(value, depth = 0, secrets = sensitiveValues()) {
  if (depth > 5) return '<omitted>';
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return '<redacted-bytes>';
  if (Array.isArray(value)) return Object.freeze(value.slice(0, 32).map((entry) => safeDetails(entry, depth + 1, secrets)));
  if (!value || typeof value !== 'object') {
    if (typeof value === 'string') return safeString(value, secrets);
    return value;
  }
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    result[key] = sensitiveKey.test(key) ? '<redacted>' : safeDetails(child, depth + 1, secrets);
  }
  return Object.freeze(result);
}

class GuestLinkError extends Error {
  constructor(code, message, details) {
    super(safeString(message));
    this.name = 'GuestLinkError';
    this.code = code;
    if (details !== undefined) {
      const detail = safeDetails(details);
      this.detail = detail;
      Object.defineProperty(this, 'details', {
        enumerable: false,
        configurable: false,
        writable: false,
        value: detail
      });
    }
  }
}

function fail(code, message, details) {
  throw new GuestLinkError(code, message, details);
}

function wrap(error, code, message, details = {}) {
  if (error instanceof GuestLinkError) throw error;
  fail(code, message, {
    ...details,
    cause: error && error.message ? error.message : String(error)
  });
}

module.exports = Object.freeze({
  GuestLinkError,
  fail,
  wrap,
  safeDetails,
  safeString
});
