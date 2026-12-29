const __s3_upload_enabled: bool = true
@external('fastly_http_req', 'send_async_streaming') declare function __s3_upload_send(req: i32, body: i32, backend: usize, size: i32, out: usize): i32
@external('fastly_http_body', 'abandon') declare function __s3_upload_abandon(body: i32): i32
@external('fastly_async_io', 'is_ready') declare function __s3_upload_ready(handle: i32, out: usize): i32
const __s3_upload_buffer: usize = memory.data(16384)
const __s3_upload_io: usize = memory.data(96)
const __s3_upload_headers: usize = memory.data(16384)
let __s3_upload_claimed: bool = false
let __s3_upload_length: i32 = -1
let __s3_upload_eof: bool = false
let __s3_upload_early: i32 = 0
let __s3_upload_problem: string = ''
function __s3_upload_length_header(): i32 {
  const name = __pulse_s3_bytes('content-length');
  store<i64>(__s3_upload_io, -1); store<i32>(__s3_upload_io + 8, 0);
  const status = __pulse_request_header_values(__pulse_fastly_request_handle, name.dataStart, name.length,
    __s3_upload_headers, 16384, 0, __s3_upload_io, __s3_upload_io + 8);
  const count = load<i32>(__s3_upload_io + 8);
  if (status != 0 || count < 2 || count > 16384 || load<i64>(__s3_upload_io) != -1 || load<u8>(__s3_upload_headers + count - 1) != 0) return -1;
  let value = 0;
  for (let i = 0; i < count - 1; i++) {
    const digit = i32(load<u8>(__s3_upload_headers + i)) - 48;
    if (digit < 0 || digit > 9) return -1;
    value = min(33554433, value * 10 + digit);
  }
  for (let i = 0; i < 2; i++) {
    const forbidden = __pulse_s3_bytes(i == 0 ? 'transfer-encoding' : 'content-encoding');
    store<i64>(__s3_upload_io, -1); store<i32>(__s3_upload_io + 8, 0);
    if (__pulse_request_header_values(__pulse_fastly_request_handle, forbidden.dataStart, forbidden.length,
      __s3_upload_headers, 16384, 0, __s3_upload_io, __s3_upload_io + 8) != 0 || load<i32>(__s3_upload_io + 8) != 0) return -1;
  }
  return value;
}
function __s3_upload_poll(index: i32): bool {
  store<i32>(__s3_upload_io + 12, 0);
  __pulse_send_error_detail_reset(__s3_upload_io + 32);
  const status = __s3_poll(__pulse_fastly_pending[index], __s3_upload_io + 32, __s3_upload_io + 12, __s3_upload_io + 16, __s3_upload_io + 20);
  if (status != 0) { __s3_upload_problem = 'transport'; return true; }
  const done = load<i32>(__s3_upload_io + 12);
  if (done != 0 && done != 1) { __s3_upload_problem = 'protocol'; return true; }
  if (!done) return false;
  const response = load<i32>(__s3_upload_io + 16), body = load<i32>(__s3_upload_io + 20);
  store<i32>(__s3_upload_io + 24, 0);
  if (fastly_http_resp_status_get(response, __s3_upload_io + 24) != 0) __s3_upload_problem = 'protocol';
  else {
    const code = load<u16>(__s3_upload_io + 24);
    __s3_upload_early = __s3_read_response(index, response, body, code);
    if (code == 200 && !__s3_upload_eof) __s3_upload_early = __s3_failure(index, 'protocol', code);
  }
  __s3_close_body(body); __s3_close_resp(response);
  return true;
}
// A successful readiness check or input close can consume the last tick.
// Fence the next read, write or normal writer finish on that same deadline.
function __s3_upload_active(index: i32): bool {
  if (__s3_remaining(index) > 0) return true;
  __s3_upload_problem = 'timeout'; return false;
}
function __s3_upload_wait(index: i32, handle: i32): bool {
  while (__s3_remaining(index) > 0) {
    if (__s3_upload_poll(index)) return false;
    store<i32>(__s3_upload_io + 28, -1);
    if (__s3_upload_ready(handle, __s3_upload_io + 28) != 0) { __s3_upload_problem = 'transport'; return false; }
    const ready = load<i32>(__s3_upload_io + 28);
    if (ready == 1) return __s3_upload_active(index);
    if (ready != 0) { __s3_upload_problem = 'protocol'; return false; }
    store<i32>(__s3_upload_io + 64, __pulse_fastly_pending[index]); store<i32>(__s3_upload_io + 68, handle);
    const remaining = __s3_remaining(index); if (remaining == 0) break;
    if (__s3_select(__s3_upload_io + 64, 2, remaining, __s3_upload_io + 72) != 0) { __s3_upload_problem = 'transport'; return false; }
    const selected = load<i32>(__s3_upload_io + 72);
    if (selected == -1) break;
    if (selected < 0 || selected > 1) { __s3_upload_problem = 'protocol'; return false; }
  }
  __s3_upload_problem = 'timeout'; return false;
}
function __s3_upload_pump(index: i32, writer: i32): bool {
  let total = 0;
  while (__s3_upload_wait(index, writer) && __s3_upload_wait(index, __pulse_fastly_request_body_handle)) {
    const size = min(16384, __s3_upload_length - total + 1);
    store<i32>(__s3_upload_io + 76, -1);
    if (fastly_http_body_read(__pulse_fastly_request_body_handle, __s3_upload_buffer, size, __s3_upload_io + 76) != 0) { __s3_upload_problem = 'transport'; return false; }
    const read = load<i32>(__s3_upload_io + 76);
    if (read < 0 || read > size || total + read > __s3_upload_length) { __s3_upload_problem = 'protocol'; return false; }
    if (read == 0) {
      if (total != __s3_upload_length) { __s3_upload_problem = 'protocol'; return false; }
      __s3_upload_eof = true; __s3_sent_bytes[index] = total; return true;
    }
    let offset = 0;
    while (offset < read) {
      if (!__s3_upload_wait(index, writer)) return false;
      store<i32>(__s3_upload_io + 80, -1);
      if (fastly_http_body_write(writer, __s3_upload_buffer + offset, read - offset, 0, __s3_upload_io + 80) != 0) { __s3_upload_problem = 'transport'; return false; }
      const written = load<i32>(__s3_upload_io + 80);
      if (written <= 0 || written > read - offset) { __s3_upload_problem = 'protocol'; return false; }
      offset += written;
    }
    total += read;
  }
  return false;
}

@external('fastly_http_req', 'framing_headers_mode_set')
declare function __s3_upload_framing(request: i32, mode: i32): i32

function __s3_upload_start(index: i32, request: i32, writer: i32, backend: Uint8Array, length: i32): void {
  __s3_upload_length = length;
  const pending = new StaticArray<i32>(1);
  // Framing may consume the last tick while we still own both handles.
  const active = __s3_remaining(index) > 0;
  const framed = active && __s3_upload_framing(request, 1) == 0;
  const expired = !active || __s3_remaining(index) == 0;
  if (expired || !framed) {
    __s3_close_req(request); __s3_close_body(writer);
    __s3_fail(index, expired ? 'timeout' : 'configuration');
    return;
  }
  __s3_dispatched[index] = true;
  if (__s3_upload_send(request, writer, backend.dataStart, backend.length, changetype<usize>(pending)) != 0) {
    __s3_close_req(request); __s3_upload_abandon(writer);
    __s3_fail(index, 'transport'); return;
  }
  __pulse_fastly_pending[index] = pending[0];
  __pulse_fastly_pending_mode[index] = PULSE_FASTLY_PENDING_ASYNC;
  const eof = __s3_upload_pump(index, writer);
  __s3_upload_release_input();
  if (eof && __s3_upload_active(index)) {
    if (__s3_close_body(writer) == 0) return;
    __s3_upload_problem = 'transport';
  } else __s3_upload_abandon(writer);
  __pulse_fastly_pending[index] = 0;
  __pulse_fastly_pending_mode[index] = PULSE_FASTLY_PENDING_NONE;
  const result = __s3_remaining(index) == 0 ? __s3_failure(index, 'timeout')
    : __s3_upload_early != 0 ? __s3_upload_early : __s3_failure(index, __s3_upload_problem);
  __pulse_fastly_ready_effect(index, result);
}
let __s3_upload_released: bool = false
function __s3_upload_release_input(): void {
  if (__s3_upload_released) return;
  __s3_upload_released = true;
  __s3_close_body(__pulse_fastly_request_body_handle);
}
