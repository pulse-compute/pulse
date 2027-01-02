'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { KV_CONDITIONAL_KINDS: portableKinds, KV_CONDITIONAL_LIMITS } = require('@pulse-compute/runtime/host');
const { FASTLY_PROVIDER_DESCRIPTOR } = require('../provider-contract.js');

// Portable admission alone cannot select an ABI implementation on this target.
const KV_CONDITIONAL_KINDS = Object.freeze([...portableKinds, 'kv.getBytes'].filter(kind => FASTLY_PROVIDER_DESCRIPTOR.capabilities.includes(kind)));

const KV_IMPORTS = Object.freeze([
  'fastly_async_io:select', 'fastly_http_body:close', 'wasi_snapshot_preview1:clock_time_get',
  'fastly_kv_store:open'
]);
function kvImports(kind) {
  if (!KV_CONDITIONAL_KINDS.includes(kind)) throw new TypeError('Unsupported Fastly Native KV effect.');
  if (kind === 'kv.list') return [...KV_IMPORTS, 'fastly_kv_store:list', 'fastly_kv_store:list_wait', 'fastly_http_body:read'];
  if (kind === 'kv.delete') return [...KV_IMPORTS.filter(key => key !== 'fastly_http_body:close'), 'fastly_kv_store:delete', 'fastly_kv_store:delete_wait'];
  return [...KV_IMPORTS, ...(kind === 'kv.getVersioned' || kind === 'kv.getBytes'
    ? ['fastly_kv_store:lookup', 'fastly_kv_store:lookup_wait_v2', 'fastly_http_body:read']
    : ['fastly_kv_store:insert', 'fastly_kv_store:insert_wait', 'fastly_http_body:new', 'fastly_http_body:write'])];
}
function kvNativeSource(plan) {
  if (!plan.effects.some(effect => KV_CONDITIONAL_KINDS.includes(effect.kind))) return '';
  const limits = Object.entries(KV_CONDITIONAL_LIMITS).map(([key, value]) => `const __KV_${key}: i32 = ${value};`).join('\n');
  const kinds = new Set(plan.effects.map(effect => effect.kind));
  const expiry = kinds.has('kv.insertIfAbsentExpiring') || kinds.has('kv.putExpiring');
  const selection = `const __KV_HAS_READ: bool = ${kinds.has('kv.getVersioned') || kinds.has('kv.getBytes')};
const __KV_HAS_BYTES: bool = ${kinds.has('kv.getBytes')};
const __KV_HAS_EXPIRY: bool = ${expiry};
const __KV_HAS_WRITE: bool = ${expiry || kinds.has('kv.insertIfAbsent') || kinds.has('kv.compareAndSwap')};
const __KV_HAS_LIST: bool = ${kinds.has('kv.list')};
const __KV_HAS_DELETE: bool = ${kinds.has('kv.delete')};`;
  const hash = kinds.has('crypto.digestText') && kinds.has('kv.getBytes') ? `
function __kv_byte_digest(view: Uint8Array, value: i32): bool {
  const digest = new Uint8Array(32);
  if (pulse_crypto_sha256_bytes_v1(view.dataStart, view.length, digest.dataStart, 32) != 1) return false;
  const alphabet = '0123456789abcdef';
  let hex = '';
  for (let i = 0; i < 32; i++) hex += alphabet.charAt(digest[i] >> 4) + alphabet.charAt(digest[i] & 15);
  __kv_set(value, 'sha256', __pulse_fastly_string_value(hex));
  return true;
}` : 'function __kv_byte_digest(view: Uint8Array, value: i32): bool { return true; }';
  return hash + '\n' + limits + '\n' + selection + '\n' + fs.readFileSync(path.join(__dirname, 'kv-native.as.ts'), 'utf8');
}
module.exports = { KV_CONDITIONAL_KINDS, KV_CONDITIONAL_LIMITS, KV_IMPORTS, kvImports, kvNativeSource };
