// This fixture runs in a fresh instance per invocation.
let attempted: bool = false
let held: i32 = -1

function failure(code: string, outcome: string = "not-written"): PulseResult {
  return new PulseResult("error").text("code", code).text("outcome", outcome)
}
function bypass(reason: string): PulseResult { return new PulseResult("bypass").text("reason", reason) }
function validKey(key: string): bool {
  // The namespace adds ten wire bytes. Reject before encoding.
  if (!key.length || key.length > 118) return false
  let separators = 0, segment = 0
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i)
    if (c == 58) {
      if (!segment) return false
      separators++
      segment = 0
    } else {
      if (!(c >= 48 && c <= 57 || c >= 65 && c <= 90 || c >= 97 && c <= 122 || c == 45 || c == 46 || c == 95)) return false
      segment++
    }
  }
  return separators == 7 && segment > 0
}
function detach(): i32 {
  const h = held
  held = -1
  return h
}
function takeClaim(key: string, claim: string): i32 {
  if (held == -1 || !pulseReturningTake(key, claim)) return -1
  return detach()
}
function releaseClaim(h: i32): i32 {
  const status = __fixture_lookup_transaction_cancel(h)
  const closed = __fixture_lookup_close(h)
  return pulseReturningCleanup(status | closed)
}
function __fixture_lookup_dispose(): void {
  if (held != -1) releaseClaim(detach())
}

function decodeHit(bytes: Uint8Array, n: i32): PulseResult {
  // Validate before decoding, including overlong forms and surrogate code points.
  for (let i = 0; i < n;) {
    const first = bytes[i++]
    if (first < 128) continue
    if (first < 194 || first > 244) return failure("utf8")
    const tail: i32 = first < 224 ? 1 : first < 240 ? 2 : 3
    if (i + tail > n || first == 224 && bytes[i] < 160 || first == 237 && bytes[i] >= 160 ||
        first == 240 && bytes[i] < 144 || first == 244 && bytes[i] >= 144) return failure("utf8")
    for (let j = 0; j < tail; j++) if ((bytes[i++] & 192) != 128) return failure("utf8")
  }
  return new PulseResult("hit").text("text", String.UTF8.decodeUnsafe(bytes.dataStart, n, false))
}
function readHit(body: i32, expected: i32): PulseResult {
  const buffer = new Uint8Array(4097)
  const out = new ArrayBuffer(4), ptr = changetype<usize>(out)
  let n = 0
  for (let i = 0; i < 64; i++) {
    if (!pulseReturningActive()) return failure("budget")
    store<i32>(ptr, -1)
    if (fastly_http_body_read(body, buffer.dataStart+n, 4097-n, ptr) != 0) return failure("read")
    const count = load<i32>(ptr)
    if (count < 0 || count > 4097-n) return failure("read")
    if (count == 0) return expected >= 0 && n != expected ? failure("read") : decodeHit(buffer, n)
    n += count
    if (n > 4096) return bypass("too-large")
    if (expected >= 0 && n > expected) return failure("read")
  }
  return failure("read")
}
function finishRead(result: PulseResult, status: i32): PulseResult {
  if (pulseReturningCleanup(status) != 0 && result.status != "error") return failure("close")
  return result
}
function openHit(h: i32, ptr: usize): PulseResult {
  if (!pulseReturningActive()) return failure("budget")
  const status = __fixture_lookup_get_length(h, ptr+32)
  if (status != 0 && status != 10) return failure("read")
  const length = load<u64>(ptr+32)
  if (status == 0 && length > 4096) return bypass("too-large")
  if (!pulseReturningActive()) return failure("budget")
  if (__fixture_lookup_get_body(h, 0, ptr, ptr+24) != 0) return failure("read")
  const body = load<i32>(ptr+24)
  const result = readHit(body, status == 0 ? i32(length) : -1)
  return finishRead(result, pulseBodyClose(body))
}
function __fixture_lookup_run(key: string): PulseResult {
  if (attempted) return failure("claim")
  attempted = true
  if (!validKey(key)) return failure("key")
  const bytes = String.UTF8.encode("pulse:ct1:" + key)
  const scratch = new ArrayBuffer(40), ptr = changetype<usize>(scratch)
  if (__fixture_lookup(changetype<usize>(bytes), bytes.byteLength, 0, ptr, ptr+16) != 0) return failure("lookup")
  const h = load<i32>(ptr+16)
  let result: PulseResult
  if (!pulseReturningActive()) result = failure("budget")
  else if (__fixture_lookup_get_state(h, ptr+20) != 0) result = failure("state", "unknown")
  else {
    const state = load<i32>(ptr+20)
    if ((state & 8) != 0) {
      const claim = pulseReturningHold(key)
      if (claim.length == 0) {
        releaseClaim(h)
        return failure("claim")
      }
      held = h
      return new PulseResult("miss").text("claim", claim)
    }
    if ((state & 7) == 3) result = openHit(h, ptr)
    else result = bypass((state & 4) != 0 ? "stale" : "unavailable")
  }
  return finishRead(result, __fixture_lookup_close(h))
}
