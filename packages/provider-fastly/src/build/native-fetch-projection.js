'use strict';

function jsonWithStatusResult(schema) {
  return [
    "      const statusKey = __pulse_fastly_string_value('status')",
    "      const status = host_value_property(response, statusKey)",
    "      if (__pulse_fastly_last_error != 0) return 0",
    "      const code = __pulse_fastly_number(status)",
    `      const body = code >= 200 && code < 300 ? host_fetch_json(response, ${schema}) : host_value_null()`,
    "      if (__pulse_fastly_last_error != 0) return 0",
    "      const result = host_value_object()",
    "      host_value_object_set(result, statusKey, status)",
    "      host_value_object_set(result, __pulse_fastly_string_value('value'), body)",
    "      return result"
  ];
}

module.exports = { jsonWithStatusResult };
