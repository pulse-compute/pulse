'use strict';

function jsonWithStatusResult(schema) {
  if (schema === 'host_value_undefined()') throw new TypeError('jsonWithStatus requires a literal schema ID.');
  return `
      const upstream = __pulse_fastly_value(response)
      const statusKey = __pulse_fastly_string_value('status')
      const status = host_value_property(response, statusKey)
      const code = __pulse_fastly_number(status)
      let body = host_value_null()
      if (__pulse_fastly_last_error == 0 && code >= 200 && code < 300) {
        const type = __pulse_fastly_fetch_header_text(upstream.responseHandle, "content-type").trim().toLowerCase()
        const separator = type.indexOf(";")
        const media = separator < 0 ? type : type.substring(0, separator).trim()
        if (media != "application/json" && !media.endsWith("+json") && (type.length > 0 || __PULSE_SCHEMA_REQUIRE_JSON)) {
          __pulse_fastly_fail(PULSE_ERROR_SCHEMA, 44, -1)
        }
        if (__pulse_fastly_last_error == 0) body = host_fetch_json(response, ${schema})
      }
      const bodyStatus = __pulse_fetch_close_body(upstream.bodyHandle)
      const responseStatus = __pulse_fetch_close_response(upstream.responseHandle)
      if (__pulse_fastly_last_error != 0) return 0
      if (bodyStatus != 0 || responseStatus != 0) { __pulse_fastly_fail(PULSE_ERROR_HOSTCALL, 43, -1); return 0 }
      const result = host_value_object()
      host_value_object_set(result, statusKey, status)
      host_value_object_set(result, __pulse_fastly_string_value('value'), body)
      return result`.split('\n');
}

module.exports = { jsonWithStatusResult };
