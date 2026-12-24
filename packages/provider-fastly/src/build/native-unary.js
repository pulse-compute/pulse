'use strict';

// Both Fastly Native shells consume the canonical unary operator IDs.
// Null, arrays, records and response handles all have JavaScript type object.
const nativeUnary = `function host_value_unary(operator: i32, handle: i32): i32 {
  if (operator == 0) return host_value_boolean(host_value_truthy(handle) == 0 ? 1 : 0)
  if (operator == 1) return host_value_number(__pulse_fastly_number(handle))
  if (operator == 2) return host_value_number(-__pulse_fastly_number(handle))
  if (operator == 4) {
    const kind = __pulse_fastly_value(handle).kind
    if (kind == PULSE_VALUE_UNDEFINED) return __pulse_fastly_string_value("undefined")
    if (kind == PULSE_VALUE_BOOLEAN) return __pulse_fastly_string_value("boolean")
    if (kind == PULSE_VALUE_NUMBER) return __pulse_fastly_string_value("number")
    if (kind == PULSE_VALUE_STRING) return __pulse_fastly_string_value("string")
    return __pulse_fastly_string_value("object")
  }
  if (operator == 5) return host_value_undefined()
  __pulse_fastly_fail(PULSE_ERROR_UNSUPPORTED, 37, -1)
  return 0
}`;

module.exports = { nativeUnary };
