'use strict';

// Only generate this path for explicitly budgeted text reads. Ordinary
// bindings in the same application retain their own S3 clock and limits.
module.exports = function instrumentReadBudget(driver, bindings, duration, boundedWait) {
  if (!boundedWait || !Number.isInteger(duration)) throw new TypeError('Fastly S3 readBudget requires a bounded returning operation and maxDurationMs.');
  const cases = bindings.map(({ index, timeoutMs, readBudget }) => {
    const { verifyMs, finalMs, sendMs, settleMs } = readBudget;
    const required = timeoutMs + verifyMs + finalMs + sendMs;
    if (required + settleMs >= duration) throw new TypeError('Fastly S3 readBudget must fit strictly inside maxDurationMs, including settlement.');
    return `    case ${index}: return i64(${required} + (__pulse_returning_reference.length ? ${settleMs} : 0)) * 1000000;`;
  });

  // Share one attempt across all opted-in aliases, including send failures.
  // Only a still-held returning right needs a settlement allowance.
  const helpers = `
let __s3_read_attempted: bool = false;
function __s3_read_need(index: i32): i64 {
  switch (index) {
${cases.join('\n')}
    default: return 0;
  }
}
function __s3_read_clock(index: i32): i64 {
  if (!__s3_read_need(index)) return __s3_clock(1);
  return __request_check(index) ? __request_last_clock : -1;
}
function __s3_read_admit(index: i32, now: i64): bool {
  const need = __s3_read_need(index);
  return !need || (!__s3_read_attempted && !__pulse_returning_cleanup_failed &&
    now >= 0 && __request_deadline - now > need);
}
`;
  function replace(before, after) {
    if (driver.split(before).length !== 2) throw new Error('Fastly S3 budget boundary drift: ' + before);
    driver = driver.replace(before, after);
  }
  replace('start = __s3_clock(1);', 'start = __s3_read_clock(index);');
  // Reject before the deadline addition can overflow. Signing consumes the
  // original S3 timeout. Never restart it at dispatch.
  replace('  __s3_deadlines[index] = start +', `  if (!__s3_read_admit(index, start)) { __s3_fail(index, 'timeout'); return; }
  __s3_deadlines[index] = start +`);
  replace('const now = __s3_clock(1);', 'const now = __s3_read_clock(index);');
  // S3 select uses whole ticks. Never pass zero or round a wait up.
  replace('function __s3_remaining(index: i32)', 'function __s3_remaining(index: i32, wait: bool = false)');
  replace('  return ns <= 0 ?', '  if (wait && __s3_read_need(index)) return ns <= 0 ? 0 : i32(ns / 1000000);\n  return ns <= 0 ?');
  replace('const timeout = __s3_remaining(index);', 'const timeout = __s3_remaining(index, true);');
  // The immediately preceding remaining() sampled the original request
  // clock after signing, credential lookup and all outbound handle setup.
  replace('  __s3_dispatched[index] = true;', `  if (!__s3_read_admit(index, __request_last_clock)) {
    __s3_close_req(req); __s3_close_body(body[0]); __s3_fail(index, 'timeout'); return;
  }
  if (__s3_read_need(index)) __s3_read_attempted = true;
  __s3_dispatched[index] = true;`);
  // Even successful response/body cleanup can cross the read cutoff.
  replace('return __pulse_fastly_effect_kind(index) == 28 && __s3_remaining(index) == 0 ?',
    'return (__pulse_fastly_effect_kind(index) == 28 || __s3_read_need(index) != 0) && __s3_remaining(index) == 0 ?');
  return helpers + driver;
};
