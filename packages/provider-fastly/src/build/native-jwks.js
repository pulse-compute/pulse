'use strict';

const { JWT_FETCHED_JWKS, jwtFixedHttps } = require('@pulse-compute/wasm-contracts/jwt/contracts');

const imports = Object.freeze(['fastly_http_req:cache_override_set', 'fastly_http_resp:status_get',
  'fastly_http_resp:header_values_get']);

function enabled(effect) {
  return effect?.kind === 'jwt.verify' && effect.resource?.keyType === JWT_FETCHED_JWKS.keyType;
}

function paired(effects, effect) {
  const fetch = effects[effects.indexOf(effect) - 1];
  const resource = effect.resource;
  const args = fetch?.result?.decoder?.arguments;
  const json = fetch?.result?.decoder?.kind === 'json' && (args?.length === 0
    || (args?.length === 1 && args[0].kind === 'literal' && typeof args[0].value === 'string' && args[0].value.length > 0));
  const inputs = new Map(fetch?.inputs?.map(input => [input.name, input.value]));
  const payload = effect.inputs?.find(input => input.name === 'payload')?.value;
  const field = name => payload?.entries?.find(entry => entry.key?.value === name)?.value;
  const issuer = field('issuer');
  const algorithms = field('algorithms');
  return enabled(effect) && Object.keys(resource).length === 4
    && typeof resource.singleton === 'boolean' && jwtFixedHttps(resource.issuer) && jwtFixedHttps(resource.keyUrl)
    && fetch?.kind === 'fetch' && fetch.resource?.kind === 'literal' && fetch.resource.value === resource.keyUrl
    && fetch.applicationEntryStableId === effect.applicationEntryStableId
    && issuer?.kind === 'literal' && issuer.value === resource.issuer
    && algorithms?.kind === 'array' && algorithms.items?.length === 1
    && algorithms.items[0].kind === 'literal' && algorithms.items[0].value === JWT_FETCHED_JWKS.algorithm
    && inputs.get('url')?.kind === 'literal' && inputs.get('url').value === resource.keyUrl
    && inputs.get('init')?.kind === 'undefined' && inputs.get('projection')?.value === 'json'
    && !effect.grouped && (fetch.grouped ? fetch.result?.valueKind === 'fetch-response' : json);
}

function source(effects) {
  if (!effects.some(enabled)) return '';
  const urls = effects.flatMap((e, index) => enabled(e)
    ? [`    case ${index - 1}: expected = ${JSON.stringify(e.resource.keyUrl)}; break`] : []);
  return `
const __PULSE_JWKS_MAX_KEYS: i32 = ${JWT_FETCHED_JWKS.maxKeys}
const __PULSE_JWKS_KID_BYTES: i32 = ${JWT_FETCHED_JWKS.maxKidBytes}
@external("fastly_http_req", "cache_override_set")
declare function __pulse_jwks_cache(handle: i32, tag: i32, ttl: i32, swr: i32): i32
function __pulse_prepare_jwks(index: i32, request: i32, method: string, url: string): bool {
  let expected = ""
  switch (index) {
${urls.join('\n')}
    default: return true
  }
  __pulse_jwt_discard_keys()
  // PASS for this one outbound request. A failed override cancels dispatch.
  return method == "GET" && url == expected && __pulse_jwks_cache(request, 1, 0, 0) == FASTLY_STATUS_OK
}

function __pulse_read_jwks(body: i32, index: i32): string {
  const limit = min<i32>(__PULSE_SCHEMA_MAX_BYTES, ${JWT_FETCHED_JWKS.maxBytes})
  if (limit <= 0) return ""
  const bytes = new Uint8Array(limit + 1), read = __pulse_fastly_out_i32()
  let total = 0
  while (total <= limit) {
    if (!__pulse_fastly_body_read_ready(body, index)) return ""
    const remaining = bytes.length - total
    if (fastly_http_body_read(body, bytes.dataStart + total, remaining, changetype<usize>(read)) != FASTLY_STATUS_OK) return ""
    const count = __pulse_fastly_out_value(read)
    if (count < 0 || count > remaining) return ""
    if (count == 0) return __pulse_request_utf8_valid(bytes, total) ? __pulse_fastly_decode(bytes, total) : ""
    total += count
  }
  return ""
}

// Unlike a singular application header getter, reject multiple values and
// partial lists. Only an absent Age is equivalent to zero.
function __pulse_jwks_header(handle: i32, name: string): string {
  const key = __pulse_fastly_utf8(name), bytes = new Uint8Array(256)
  const end = new StaticArray<i64>(1), written = new StaticArray<i32>(1)
  written[0] = -1
  const status = __pulse_response_header_values(handle, changetype<usize>(key), key.byteLength,
    bytes.dataStart, bytes.length, 0, changetype<usize>(end), changetype<usize>(written))
  const count = written[0]
  if (status != FASTLY_STATUS_OK || count < 0 || count > bytes.length || (end[0] != -1 && end[0] != 0)) return ""
  if (!count) return name == "age" ? "0" : ""
  if (bytes[count - 1] != 0) return ""
  for (let i = 0; i < count - 1; i++) if (bytes[i] < 32 || bytes[i] > 126) return ""
  return __pulse_fastly_decode(bytes, count - 1)
}

function __pulse_receive_jwks(handle: i32, index: i32, singleton: bool, grouped: bool, schemaId: string): i32 {
  const response = __pulse_fastly_value(handle)
  const head = response.responseHandle, body = response.bodyHandle
  const status = __pulse_fastly_out_i32()
  let text = ""
  if (fastly_http_resp_status_get(head, changetype<usize>(status)) == FASTLY_STATUS_OK && status[0] == 200) {
    const type = __pulse_jwks_header(head, "content-type").split(";")[0].trim().toLowerCase()
    const age = __pulse_jwks_header(head, "age")
    if ((type == "application/json" || type == "application/jwk-set+json")
        && age == "0") {
      text = __pulse_read_jwks(body, index)
    }
  }
  const bodyClosed = __pulse_fetch_close_body(body)
  const headClosed = __pulse_fetch_close_response(head)
  if (!text.length || bodyClosed != FASTLY_STATUS_OK || headClosed != FASTLY_STATUS_OK)
    return __pulse_jwt_fail(index, __PULSE_JWT_ERROR_KEY_INVALID, 230)
  const doc = __pulse_jwt_capture_keys(index + 1, text, singleton)
  if (doc <= 0) return __pulse_jwt_fail(index, __PULSE_JWT_ERROR_KEY_INVALID, 231)
  // Grouped fetches keep their response handle until the continuation calls
  // .json(). Return the same validated document without a second body read.
  if (!grouped) return schemaId.length ? __pulse_fastly_schema_apply(schemaId, doc, false) : doc
  response.jwksDocument = doc
  return handle
}
`;
}
module.exports = { enabled, paired, imports, source };
