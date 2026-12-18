// Qualification probe only. Emit invocation-relative nanoseconds and fixed flags.
// No raw keys, claims, handles or headers cross this boundary.
@external("fastly_async_io", "is_ready")
declare function probeReady(h: i32, out: usize): i32
let probeStart: i64 = 0
let dispatch: i64 = -1, observed: i64 = -1, enter: i64 = -1, wake: i64 = -1
let releaseAt: i64 = -1, settled: i64 = -1, delivered: i64 = -1
let readiness: i32 = -1, granted: i32 = 0, transfer: i32 = 0, acknowledged: i32 = 0
let signal = ""
function stamp(): i64 {
  const out = new StaticArray<i64>(1)
  if (wasi_snapshot_preview1_clock_time_get(1, 1, changetype<usize>(out)) != 0) return -1
  return out[0] - probeStart
}

// Only the designated revoked probe can signal. The content handler checks
// this fresh trial's signal before recording revocation and releasing the owner.
function notifyPending(): i32 {
  const url = String.UTF8.encode("https://origin.test/pending")
  const backend = String.UTF8.encode("origin"), name = String.UTF8.encode("x-access")
  const value = String.UTF8.encode(signal)
  const out = new StaticArray<i32>(6), p = changetype<usize>(out)
  if (fastly_http_req_new(p) != 0) return -1
  if (fastly_http_req_uri_set(out[0], changetype<usize>(url), url.byteLength) != 0 ||
      fastly_http_req_header_append(out[0], changetype<usize>(name), name.byteLength,
        changetype<usize>(value), value.byteLength) != 0 || fastly_http_body_new(p+4) != 0) {
    __pulse_fetch_close_request(out[0])
    return -1
  }
  if (fastly_http_req_send_async(out[0],out[1],changetype<usize>(backend),backend.byteLength,p+8) != 0) {
    __pulse_fetch_close_request(out[0])
    __pulse_fetch_close_body(out[1])
    return -1
  }
  const left = __pulse_returning_cutoff - __request_clock()
  if (left < 1000000) return -1
  out[3] = -1
  if (__request_select(p+8, 1, i32(left / 1000000), p+12) != 0 || out[3] != 0) return -1
  const detail = new StaticArray<i32>(__PULSE_SEND_ERROR_DETAIL_WORDS)
  __pulse_send_error_detail_reset(changetype<usize>(detail))
  if (fastly_http_req_pending_req_wait_v2(out[2],changetype<usize>(detail),p+16,p+20) != 0) return -1
  const ok = fastly_http_resp_status_get(out[4],p) == 0 && out[0] == 200
  __pulse_fetch_close_response(out[4])
  __pulse_fetch_close_body(out[5])
  return ok ? 1 : -1
}
function observePending(h: i32): void {
  const ready = new StaticArray<i32>(1)
  ready[0] = -1
  if (probeReady(h,changetype<usize>(ready)) == 0) readiness = ready[0]
  observed = stamp()
  if (readiness == 0 && signal.length) acknowledged = notifyPending()
}
function recordProbe(h: i32): void {
  const at = stamp()
  const data = dispatch.toString()+","+observed.toString()+","+readiness.toString()+","+enter.toString()+","+
    granted.toString()+","+wake.toString()+","+releaseAt.toString()+","+transfer.toString()+","+
    settled.toString()+","+delivered.toString()+","+at.toString()+","+acknowledged.toString()+","+
    pulse_fastly_returning_cleanup_failed().toString()
  const name = String.UTF8.encode("x-b05"), value = String.UTF8.encode(data)
  fastly_http_resp_header_append(h,changetype<usize>(name),name.byteLength,changetype<usize>(value),value.byteLength)
}
