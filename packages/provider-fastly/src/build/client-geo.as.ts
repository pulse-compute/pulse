// Compute supplies the downstream peer address as network-order octets. Neither
// the address nor the full geo record is an application-visible value.
@external("fastly_http_downstream", "downstream_client_ip_addr")
declare function __geo_ip(request: i32, address: usize, written: usize): i32
@external("fastly_geo", "lookup")
declare function __geo_lookup(address: usize, length: i32, buffer: usize, capacity: i32, written: usize): i32

let __geo_loaded: bool = false
let __geo_country: string = ""
let __geo_region: string = ""

function __geo_code(record: __PulseFastlyValue, key: string, country: bool): string {
  const field = __pulse_fastly_value(__pulse_fastly_payload_field(record, key))
  if (field.kind != PULSE_VALUE_STRING) return ""
  const code = field.text
  if (country ? code.length != 2 : (code.length < 1 || code.length > 3)) return ""
  for (let i = 0; i < code.length; i++) {
    const c = code.charCodeAt(i)
    if (c >= 65 && c <= 90) continue
    if (country || c < 48 || c > 57) return ""
  }
  return code
}

function __geo_load(): void {
  __geo_loaded = true
  const address = new Uint8Array(16)
  const written = new StaticArray<i32>(1)
  const status = __geo_ip(__pulse_fastly_request_handle, address.dataStart, changetype<usize>(written))
  const length = written[0]
  if (status != 0 || (length != 4 && length != 16)) {
    memory.fill(address.dataStart, 0, 16)
    return
  }
  const bytes = new Uint8Array(4096)
  written[0] = 0
  const result = __geo_lookup(address.dataStart, length, bytes.dataStart, bytes.length, changetype<usize>(written))
  memory.fill(address.dataStart, 0, 16)
  const size = written[0]
  if (result != 0 || size <= 0 || size > bytes.length) return
  const parser = new __PulseJsonParser(String.UTF8.decodeUnsafe(bytes.dataStart, size, false))
  const handle = parser.parse()
  if (parser.failed || handle <= 0) return
  const record = __pulse_fastly_value(handle)
  if (record.kind != PULSE_VALUE_OBJECT) return
  __geo_country = __geo_code(record, "country_code", true)
  __geo_region = __geo_code(record, "region", false)
}

function __geo_read(slot: i32): i32 {
  if (!__geo_loaded) __geo_load()
  const value = slot == 3 ? __geo_country : __geo_region
  return value.length == 0 ? host_value_undefined() : __pulse_fastly_string_value(value)
}
