// Fastly starts this module once per invocation. Cache strings, never handles
// into the value arena (which may be collected across continuations).
@external("wasi_snapshot_preview1", "environ_sizes_get")
declare function __meta_sizes(count: usize, bytes: usize): i32
@external("wasi_snapshot_preview1", "environ_get")
declare function __meta_get(entries: usize, bytes: usize): i32

let __meta_loaded: bool = false
let __meta_pop: string = ""
let __meta_region: string = ""
let __meta_trace: string = ""

function __meta_matches(p: usize, end: usize, key: string): bool {
  if (end - p < <usize>key.length) return false
  for (let i = 0; i < key.length; i++) {
    if (load<u8>(p + i) != key.charCodeAt(i)) return false
  }
  return true
}

function __meta_value(p: usize, end: usize): string {
  for (let i = 0; i <= 64 && p + i < end; i++) {
    const byte = load<u8>(p + i)
    if (byte == 0) return String.UTF8.decodeUnsafe(p, i, false)
    if (byte < 33 || byte > 126) break
  }
  return ""
}

function __meta_load(): void {
  __meta_loaded = true
  const sizes = new Uint32Array(2)
  if (__meta_sizes(sizes.dataStart, sizes.dataStart + 4) != 0) return
  const count = sizes[0], length = sizes[1]
  if (count == 0 || count > 128 || length == 0 || length > 8192) return
  const entries = new Uint32Array(count + 1)
  const bytes = new Uint8Array(length)
  const start = bytes.dataStart, end = start + length
  if (__meta_get(entries.dataStart, start) == 0) {
    for (let i: u32 = 0; i < count; i++) {
      const p = entries[i]
      if (p < start || p >= end) continue
      if (__meta_matches(p, end, "FASTLY_POP=")) __meta_pop = __meta_value(p + 11, end)
      else if (__meta_matches(p, end, "FASTLY_REGION=")) __meta_region = __meta_value(p + 14, end)
      else if (__meta_matches(p, end, "FASTLY_TRACE_ID=")) __meta_trace = __meta_value(p + 16, end)
    }
  }
  memory.fill(start, 0, length)
}

function host_request_execution_metadata(slot: i32): i32 {
  if (!__meta_loaded) __meta_load()
  const value = slot == 0 ? __meta_pop : slot == 1 ? __meta_region : slot == 2 ? __meta_trace : ""
  return value.length == 0 ? host_value_undefined() : __pulse_fastly_string_value(value)
}
