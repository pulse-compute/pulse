// One entropy call per operation, made only while serving the active request.
@external("wasi_snapshot_preview1", "random_get")
declare function __pulse_random_get(pointer: usize, length: usize): i32

function __pulse_fastly_handle_begin(index: i32, outer: __PulseFastlyValue): void {
  const result = host_value_object()
  const bytes = new Uint8Array(32)
  const ok = __pulse_random_get(bytes.dataStart, 32) == 0
  if (ok) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    let value = ''
    let bits = 0, pending = 0
    for (let i = 0; i < 32; i++) {
      pending = (pending << 8) | unchecked(bytes[i])
      bits += 8
      while (bits >= 6) {
        bits -= 6
        value += alphabet.charAt((pending >>> bits) & 63)
      }
    }
    value += alphabet.charAt((pending << (6 - bits)) & 63)
    __pulse_fastly_remember_secret(value)
    host_value_object_set(result, __pulse_fastly_string_value('value'), __pulse_fastly_string_value(value))
  }
  bytes.fill(0)
  host_value_object_set(result, __pulse_fastly_string_value('status'), __pulse_fastly_string_value(ok ? 'ok' : 'unavailable'))
  __pulse_fastly_ready_effect(index, result)
}
