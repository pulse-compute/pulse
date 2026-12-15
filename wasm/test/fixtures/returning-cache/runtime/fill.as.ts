function __fixture_fill_dispose(): void {}
function rejectFill(result: PulseResult): PulseResult {
  return releaseClaim() == 0 ? result : failure("cancel", "unknown")
}
function completeWrite(writer: i32, bytes: ArrayBuffer, out: usize): bool {
  let offset = 0
  for (let i = 0; offset < bytes.byteLength && i < 64; i++) {
    if (!pulseReturningActive()) return false
    store<i32>(out, 0)
    const remaining = bytes.byteLength-offset
    if (fastly_http_body_write(writer, changetype<usize>(bytes)+offset, remaining, 0, out) != 0) return false
    const count = load<i32>(out)
    if (count <= 0 || count > remaining) return false
    offset += count
  }
  return offset == bytes.byteLength && pulseReturningActive()
}
function __fixture_fill_run(key: string, claim: string, text: string, ttl: f64): PulseResult {
  if (held == -1 || heldKey != key || claim != "first") return failure("claim")
  if (ttl < 1 || ttl > 300 || ttl != Math.floor(ttl)) return rejectFill(failure("ttl"))
  if (text.length > 4096) return rejectFill(bypass("too-large"))
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0xd800 || c > 0xdfff) continue
    if (c > 0xdbff || ++i >= text.length || (text.charCodeAt(i) & 0xfc00) != 0xdc00) return rejectFill(failure("utf8"))
  }
  const bytes = String.UTF8.encode(text)
  if (bytes.byteLength > 4096) return rejectFill(bypass("too-large"))
  const config = new ArrayBuffer(128), ptr = changetype<usize>(config)
  store<u64>(ptr, u64(ttl) * 1000000000)
  store<u64>(ptr+48, bytes.byteLength)
  const h = held
  if (!pulseReturningActive()) return rejectFill(failure("budget"))
  if (__fixture_fill(h, 64, ptr, ptr+120) != 0) return rejectFill(failure("insert","unknown"))
  held = -1
  heldKey = ""
  const writer = load<i32>(ptr+120)
  const written = completeWrite(writer, bytes, ptr+124)
  const status = written ? pulseBodyClose(writer) : pulseBodyAbandon(writer)
  const closed = __fixture_lookup_close(h)
  if (!written || status != 0) return failure("write", "unknown")
  return closed == 0 ? new PulseResult("filled") : failure("close", "committed")
}
