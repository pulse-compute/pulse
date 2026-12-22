// The host receives the original bytes. Only the three tri-state flags survive
// in the snapshot, independently of the lifetime of temporary JSON handles.
@external("fastly_device_detection", "lookup")
declare function __device_lookup(agent: usize, length: i32, buffer: usize, capacity: i32, written: usize): i32

let __device_loaded: bool = false
let __device_mobile: i32 = -1
let __device_tablet: i32 = -1
let __device_bot: i32 = -1

function __device_flag(device: __PulseFastlyValue, name: string): i32 {
  const field = __pulse_fastly_value(__pulse_fastly_payload_field(device, name))
  return field.kind == PULSE_VALUE_BOOLEAN ? field.boolean : -1
}

function __device_load(): void {
  __device_loaded = true
  // This optional observation must not set the request's fatal header error.
  const key = __pulse_fastly_utf8("user-agent")
  const agent = new Uint8Array(4096)
  const written = new StaticArray<i32>(1)
  const status = fastly_http_req_header_value_get(__pulse_fastly_request_handle,
    changetype<usize>(key), key.byteLength, agent.dataStart, agent.length, changetype<usize>(written))
  const length = written[0]
  if (status != 0 || length <= 0 || length > agent.length) return
  const bytes = new Uint8Array(4096)
  written[0] = 0
  const result = __device_lookup(agent.dataStart, length, bytes.dataStart, bytes.length, changetype<usize>(written))
  memory.fill(agent.dataStart, 0, length)
  const size = written[0]
  if (result != 0 || size <= 0 || size > bytes.length) return
  const parser = new __PulseJsonParser(String.UTF8.decodeUnsafe(bytes.dataStart, size, false))
  const handle = parser.parse()
  if (parser.failed || handle <= 0) return
  const record = __pulse_fastly_value(handle)
  if (record.kind != PULSE_VALUE_OBJECT) return
  const device = __pulse_fastly_value(__pulse_fastly_payload_field(record, "device"))
  if (device.kind != PULSE_VALUE_OBJECT) return
  __device_mobile = __device_flag(device, "is_mobile")
  __device_tablet = __device_flag(device, "is_tablet")
  __device_bot = __device_flag(device, "is_bot")
}

function __device_read(slot: i32): i32 {
  if (!__device_loaded) __device_load()
  const flag = slot == 5 ? __device_mobile : (slot == 6 ? __device_tablet : __device_bot)
  return flag < 0 ? host_value_undefined() : host_value_boolean(flag)
}
