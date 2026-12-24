// Only present for a statically paired fetch and verification. Snapshot the
// validated key bytes before returning the decoded document to user code.
class __PulseFetchedKey {
  constructor(public kid: string | null, public bytes: Uint8Array) {}
}

let __pulse_jwt_key_owner: i32 = -1
let __pulse_jwt_key_set = new Array<__PulseFetchedKey>()

function __pulse_jwt_discard_keys(): void {
  __pulse_jwt_key_owner = -1
  __pulse_jwt_key_set.length = 0
}

function __pulse_jwt_public_rsa(item: __PulseFastlyValue, singleton: bool): __PulseFetchedKey | null {
  if (item.kind != PULSE_VALUE_OBJECT || __pulse_jwt_string_member(item, "kty") != "RSA") return null
  for (let i = 0; i < item.keys.length; i++) {
    const name = item.keys[i]
    if (name == "kty" || name == "n" || name == "e" || name == "kid") continue
    if (name == "alg" && __pulse_jwt_string_member(item, name) == "RS256") continue
    if (name == "use" && __pulse_jwt_string_member(item, name) == "sig") continue
    if (name == "key_ops") {
      const ops = __pulse_fastly_value(item.values[i])
      if (ops.values.length == 1 && __pulse_jwt_array_contains(ops, "verify")) continue
    }
    return null
  }
  const kid = __pulse_jwt_string_member(item, "kid")
  if (kid === null) {
    if (!singleton || __pulse_jwt_has_field(item, "kid")) return null
  } else if (!kid.length || kid.indexOf("\0") >= 0 || String.UTF8.byteLength(kid) > __PULSE_JWKS_KID_BYTES) return null

  const modulus = __pulse_jwt_string_member(item, "n")
  const exponent = __pulse_jwt_string_member(item, "e")
  if (modulus === null || exponent === null || modulus.length > 683 || exponent.length > 6
      || (singleton && exponent != "AQAB")) return null
  const n = __pulse_jwt_base64url_decode(modulus)
  const e = __pulse_jwt_base64url_decode(exponent)
  if (n === null || e === null || (n.length != 256 && n.length != 384 && n.length != 512)
      || n[0] < 128 || !(n[n.length - 1] & 1) || !e.length || e.length > 4 || !e[0]
      || (e.length == 1 && e[0] < 3) || !(e[e.length - 1] & 1)) return null
  // Same public-key frame as a static RSA artifact. Verification stays in
  // the already selected Crypto guest.
  const bytes = new Uint8Array(8 + n.length)
  store<u32>(bytes.dataStart, n.length)
  bytes.set(n!, 4)
  bytes.set(e!, bytes.length - e.length)
  return new __PulseFetchedKey(kid, bytes)
}

function __pulse_jwt_capture_keys(owner: i32, text: string, singleton: bool): i32 {
  const parser = new __PulseJsonParser(text)
  parser.jwks = true
  const handle = parser.parse()
  if (parser.failed || handle <= 0) return 0
  const doc = __pulse_fastly_value(handle)
  if (doc.kind != PULSE_VALUE_OBJECT || doc.keys.length != 1) return 0
  const keys = __pulse_fastly_value(__pulse_jwt_object_field(doc, "keys"))
  if (keys.kind != PULSE_VALUE_ARRAY || !keys.values.length || keys.values.length > __PULSE_JWKS_MAX_KEYS
      || (singleton && keys.values.length != 1)) return 0
  const snapshot = new Array<__PulseFetchedKey>()
  for (let i = 0; i < keys.values.length; i++) {
    const key = __pulse_jwt_public_rsa(__pulse_fastly_value(keys.values[i]), singleton)
    if (key === null) return 0
    for (let j = 0; j < i; j++) if (snapshot[j].kid == key.kid) return 0
    snapshot.push(key)
  }
  __pulse_jwt_key_set = snapshot
  __pulse_jwt_key_owner = owner
  return handle
}

function __pulse_jwt_take_key(effectIndex: i32, kid: string | null): Uint8Array | null {
  if (effectIndex != __pulse_jwt_key_owner) return null
  let selected: Uint8Array | null = null
  for (let i = 0; i < __pulse_jwt_key_set.length; i++) {
    const key = __pulse_jwt_key_set[i]
    if (key.kid == kid) selected = key.bytes
  }
  __pulse_jwt_discard_keys()
  return selected
}
