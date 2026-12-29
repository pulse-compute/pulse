'use strict';
const {normalizeRequestDuration} = require('@pulse-compute/runtime/host');

function instrumentRequestBudget(input, duration, plan, lifecycle, fetchAccounting, options, operationWaitKinds) {
  const { boundedWait, timeoutDiagnostics } = require('./request-budget-source.js').budgetOptions(options);
  const ms = normalizeRequestDuration(duration);
  if (ms === undefined) return input;
  let source = input;
  const replace = (before, after) => {
    if (!source.includes(before)) throw new Error('Fastly request budget boundary drift: ' + before.slice(0, 100));
    source = source.replace(before, after);
  };
  // Waits compare absolute signed nanoseconds. Reject an unrepresentable
  // request deadline before addition. Preserve unselected driver bytes.
  const deadline = boundedWait ? `const startNs = __request_clock();
  const durationNs = i64(${ms}) * 1000000;
  if (startNs < 0 || startNs > i64.MAX_VALUE - durationNs) __request_expired = true;
  else __request_deadline = startNs + durationNs;` : `__request_deadline = __request_clock() + i64(${ms}) * 1000000;`;
  replace('  __pulse_fastly_last_error = fastly_abi_init', `${timeoutDiagnostics ? '  __request_diag_reset();\n' : ''}  __request_expired = false; __request_error_response = false; __request_last_clock = -1;
  ${deadline}${timeoutDiagnostics ? '\n  __request_diag_origin = __request_last_clock;' : ''}
  __pulse_fastly_last_error = fastly_abi_init`);
  replace('  const handles = new StaticArray<i32>(2)\n  const downstreamStatus', `  if (!__request_check()) { __request_send_timeout(); return; }
  const handles = new StaticArray<i32>(2)
  const downstreamStatus`);
  if (timeoutDiagnostics) replace('  __pulse_fastly_request_handle = load<i32>(changetype<usize>(handles))',
    '  __pulse_fastly_request_handle = load<i32>(changetype<usize>(handles))\n  __request_diag_capture_probe();');
  replace('function host_effect_begin(effectIndex: i32, payload: i32): void {', `function host_effect_begin(effectIndex: i32, payload: i32): void {\n  if (!__request_check(effectIndex${timeoutDiagnostics ? ', 1' : ''})) return;`);
  replace('function __pulse_invocation_settle(index: i32, ticket: i32, result: i32): i32 {', `function __pulse_invocation_settle(index: i32, ticket: i32, result: i32): i32 {\n  if (!__request_check(index${timeoutDiagnostics ? ', 3' : ''})) return 0;`);
  replace('  let runStatus = pulse_start()', '  if (!__request_check()) { __request_send_timeout(); return; }\n  let runStatus = pulse_start()');
  // S3 and conditional KV wait on the earlier operation/request deadline.
  // A generic select first would consume the handler's recovery time.
  const genericWait = operationWaitKinds.map(kind => 'kind != ' + kind).join(' && ') || 'true';
  replace('function __pulse_fastly_resolve_effect(effectIndex: i32): i32 {', `function __pulse_fastly_resolve_effect(effectIndex: i32): i32 {
  if (!__request_check(effectIndex)) return 0;
  const kind = __pulse_fastly_effect_kind(effectIndex);
  if (unchecked(__pulse_fastly_pending_mode[effectIndex]) == PULSE_FASTLY_PENDING_ASYNC && !(kind == 1 && __pulse_fetch_has_deadlines()) && ${genericWait}) {
    if (!__request_wait(unchecked(__pulse_fastly_pending[effectIndex]), effectIndex)) return 0;
  }`);
  replace('function __pulse_fastly_body_read_ready(handle: i32, effectIndex: i32): bool { return true }', 'function __pulse_fastly_body_read_ready(handle: i32, effectIndex: i32): bool { return __request_wait(handle, effectIndex) }');
  replace('while (offset < bytes.byteLength) { const written', 'while (offset < bytes.byteLength) { if (!__request_check()) return 1; const written');
  replace(`function ${lifecycle?.legacyName('__pulse_fastly_send_result') || '__pulse_fastly_send_result'}(handle: i32): i32 {`, `function ${lifecycle?.legacyName('__pulse_fastly_send_result') || '__pulse_fastly_send_result'}(handle: i32): i32 { if (!__request_check()) return 1;`);
  replace('return fastly_http_resp_send_downstream(responseHandle, bodyHandle, 0)', 'if (!__request_check()) return 1; return fastly_http_resp_send_downstream(responseHandle, bodyHandle, 0)');
  replace('if (sendStatus != FASTLY_STATUS_OK) __pulse_fastly_fail(PULSE_ERROR_HOSTCALL, 104, -1)', 'if (sendStatus != FASTLY_STATUS_OK) { if (__request_expired) { __request_send_timeout(); return; } __pulse_fastly_fail(PULSE_ERROR_HOSTCALL, 104, -1); }');
  const send = fetchAccounting ? '__fca_dispatch' : 'fastly_http_req_send_async';
  replace('status = ' + send + '(requestHandle', 'if (!__request_check(effectIndex)) return; status = ' + send + '(requestHandle');
  replace('function __pulse_fastly_ready_effect(effectIndex: i32, handle: i32): void {', 'function __pulse_fastly_ready_effect(effectIndex: i32, handle: i32): void { if (!__request_check(effectIndex)) return;');
  replace(`function ${lifecycle?.legacyName('__pulse_fastly_jwt_send_error') || '__pulse_fastly_jwt_send_error'}(): void {`, `function ${lifecycle?.legacyName('__pulse_fastly_jwt_send_error') || '__pulse_fastly_jwt_send_error'}(): void { if (__request_expired || !__request_check()) { __request_send_timeout(); return; }`);
  source = source.replaceAll('runStatus = pulse_resume()', 'if (!__request_check()) { __request_send_timeout(); return; }\n    runStatus = pulse_resume()');
  if (boundedWait) {
    // Hard expiry after setter acceptance can leave a ready continuation.
    // A later call to the exported resume must not resurrect that request.
    const { CANONICAL_NATIVE_RUN_STATUS } = require('@pulse-compute/wasm-contracts/handler/canonical-native-runtime');
    const resume = 'export function pulse_resume(): i32 {';
    replace(resume, resume + `\n  if (__pulse_invocation_closed || __request_expired || __request_error_response) return ${CANONICAL_NATIVE_RUN_STATUS.INVALID_RESUME};`);
  }
  replace('  const result = pulse_result_handle()', '  if (!__request_check()) { __request_send_timeout(); return; }\n  const result = pulse_result_handle()');
  const conditionalKv = source.includes('function __pulse_fastly_kv_conditional_begin(');
  if (conditionalKv) {
    // Latch a failed or regressing KV sample on the owning request. A shorter
    // operation deadline still leaves the handler its remaining request time.
    replace('return __kv_host_clock();', 'return __request_remaining() > 0 ? __request_last_clock : -1;');
    replace('__kv_deadline[index] = start + i64(__KV_timeoutMs) * 1000000;', '__kv_deadline[index] = min<i64>(__request_deadline, start + i64(__KV_timeoutMs) * 1000000);');
  }
  if (timeoutDiagnostics && conditionalKv) {
    replace('function __pulse_fastly_kv_conditional_begin(index: i32, payload: __PulseFastlyValue): void {',
      'function __pulse_fastly_kv_conditional_begin(index: i32, payload: __PulseFastlyValue): void {\n  __request_diag_kv_reset(index);');
    for (const call of ['list', 'delete', 'lookup', 'insert']) {
      replace('status = fastly_kv_store_' + call + '(storeHandle[0]',
        '__request_diag_kv_dispatch(index);\n    status = fastly_kv_store_' + call + '(storeHandle[0]');
    }
  }
  if (source.includes('__s3_deadlines[index] = start +')) {
    // S3 owns its wait. Share the checked request clock for every monotonic
    // sample, including reads around select, but keep SigV4 on wall time.
    const clock = 'function __s3_clock(id: i32): i64 {';
    replace(clock, clock + '\n  if (id == 1) return __request_remaining() > 0 ? __request_last_clock : -1;');
    replace('__s3_deadlines[index] = start + i64(binding.timeout) * 1000000;', '__s3_deadlines[index] = min<i64>(__request_deadline, start + i64(binding.timeout) * 1000000);');
  }
  if (source.includes('function __pulse_fastly_write_binary(')) replace('const written = new StaticArray<i32>(1); let offset = 0;\n  while (offset < data.length) {', 'const written = new StaticArray<i32>(1); let offset = 0;\n  while (offset < data.length) { if (!__request_check()) return 1;');
  replace('function __pulse_fetch_request_check(index: i32): bool { return true }', 'function __pulse_fetch_request_check(index: i32): bool { return __request_check(index) }');
  replace('function __pulse_fetch_request_remaining(): i32 { return 2147483647 }', 'function __pulse_fetch_request_remaining(): i32 { return __request_remaining() }');
  if (plan.callables?.length || plan.binaryResources || plan.numericWorkspaces?.length) replace('function __pulse_resource_request_check(): bool { return true }', 'function __pulse_resource_request_check(): bool { return __request_check() }');
  return source + '\n' + require('./request-budget-source.js').runtimeSource(
    lifecycle, plan.capabilities.includes('request.body.forward'), fetchAccounting, { boundedWait, timeoutDiagnostics })
    + (timeoutDiagnostics ? '\n' + require('./request-timeout-diagnostics.js').runtimeSource(plan, ms) : '');
}
module.exports = {instrumentRequestBudget};
