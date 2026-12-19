'use strict';

// A positional boolean meant different things on the two development branches.
function budgetOptions(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => !['boundedWait', 'timeoutDiagnostics'].includes(key) || typeof options[key] !== 'boolean')) {
    throw new TypeError('Expected named boolean request budget options (boundedWait, timeoutDiagnostics).');
  }
  return { boundedWait: options.boundedWait === true, timeoutDiagnostics: options.timeoutDiagnostics === true };
}

function runtimeSource(lifecycle, forwarding = false, fetchAccounting = false, options) {
  const { boundedWait, timeoutDiagnostics } = budgetOptions(options);
  const name = lifecycle?.legacyName('__request_send_timeout') || '__request_send_timeout';
  // Leave 2% (at most 20 ms) for the already-reserved failure response.
  // select uses whole milliseconds. Keep at least one tick for short requests.
  const durationMs = fetchAccounting ? fetchAccounting.durationNs / 1000000 : 1;
  const reserveMs = Math.min(20, Math.ceil(durationMs / 50), durationMs - 1);
  return `// Provider-owned request lifecycle. No wall time or caller header grants time.
@external('fastly_async_io', 'select') declare function __request_select(handles: usize, count: i32, timeout: i32, done: usize): i32
let __request_deadline: i64 = -1;
let __request_last_clock: i64 = -1;
let __request_expired: bool = false;
let __request_error_response: bool = false;
export function pulse_fastly_request_expired(): i32 { return __request_expired ? 1 : 0; }
const __request_clock_result = new StaticArray<i64>(1);
function __request_clock(): i64 {
  const out = __request_clock_result;${boundedWait ? '\n  out[0] = -1;' : ''}
  if (wasi_snapshot_preview1_clock_time_get(1, 1, changetype<usize>(out)) != 0 || out[0] < __request_last_clock) {
    __request_expired = true;
    return -1;
  }
  __request_last_clock = out[0];
  return out[0];
}
function __request_remaining(): i32 {
  if (__request_expired) return 0;
  const now = __request_clock();
  if (now < 0 || now >= __request_deadline) { __request_expired = true; return 0; }
  return i32((__request_deadline - now + 999999) / 1000000);
}
function __request_check(index: i32 = -1${timeoutDiagnostics ? ', phase: i32 = 0' : ''}): bool {
  if (__request_error_response) return true;
  if (__request_remaining() > 0) return true;
  __pulse_fastly_fail(PULSE_ERROR_HOSTCALL, 260, index);
${timeoutDiagnostics ? '  __request_diag_emit(index, phase);\n' : ''}  return false;
}
${fetchAccounting ? `const __request_wait_handles = new StaticArray<i32>(1), __request_wait_ready = new StaticArray<i32>(1);
// Limit blocking waits only. Cleanup and the one protected send still use the
// original request clock. Never latch hard expiry just to end a fetch wait.
function __fca_wait_remaining(index: i32): i32 {
  const remaining = __request_remaining();
  if (remaining <= 0) { __request_check(index${timeoutDiagnostics ? ', 2' : ''}); return 0; }
  if (remaining > ${reserveMs}) return remaining - ${reserveMs};
  __pulse_fastly_fail(PULSE_ERROR_TRANSPORT, 271, index);
  return 0;
}` : ''}
function __request_wait(handle: i32, index: i32): bool {
${fetchAccounting ? `  const fetchBody = __fetch_ra !== null && handle != __pulse_fastly_request_body_handle;
  const remaining = fetchBody ? __fca_wait_remaining(index) : __request_remaining();
  if (remaining <= 0) return !fetchBody && __request_check(index${timeoutDiagnostics ? ', 2' : ''});` : `  const remaining = __request_remaining();
  if (remaining <= 0) return __request_check(index${timeoutDiagnostics ? ', 2' : ''});`}
  const handles = ${fetchAccounting ? '__request_wait_handles' : 'new StaticArray<i32>(1)'}, ready = ${fetchAccounting ? '__request_wait_ready' : 'new StaticArray<i32>(1)'};
  handles[0] = handle;
  const status = __request_select(changetype<usize>(handles), 1, remaining, changetype<usize>(ready));
  if (status != 0) { __pulse_fastly_fail(PULSE_ERROR_HOSTCALL, 261, index); return false; }
${fetchAccounting ? '  if (fetchBody && ready[0] == -1) { __pulse_fastly_fail(PULSE_ERROR_TRANSPORT, 271, index); return false; }\n' : ''}  if (ready[0] == -1) __request_expired = true;
  return __request_check(index${timeoutDiagnostics ? ', 2' : ''});
}
${lifecycle?.active ? `function __request_send_timeout(): void {\n${timeoutDiagnostics ? '  __request_diag_emit();\n' : ''}${lifecycle.site('response-timeout')}\n  ${name}()\n}\n` : ''}function ${name}(): void {
${timeoutDiagnostics ? '  __request_diag_emit();\n' : ''}${fetchAccounting ? '  if (__fca_error()) return;\n' : ''}${forwarding ? '  if (__fwd_ra !== null) { __fwd_fail(504); __fwd_error_response(); return; }\n' : ''}  // A timeout says nothing about remote acceptance of dispatched writes.
  __request_error_response = true;
  __pulse_fastly_last_error = 0;
  const options = host_value_object();
  host_value_object_set(options, __pulse_fastly_string_value('status'), host_value_number(504.0));
  const response = host_response_text(__pulse_fastly_string_value('Gateway Timeout'), options);
  __pulse_fastly_last_error = 0;
  const status = __pulse_fastly_send_result(response);
  if (status != 0) __pulse_fastly_fail(PULSE_ERROR_HOSTCALL, 262, -1);
}
`;
}
module.exports = { budgetOptions, runtimeSource };
