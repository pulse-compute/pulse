// Fastly Native realization of the runtime-owned K1/K2 conditional KV contract.
// Limits are generated from runtime/host. No SDK or unconditional CAS fallback.
@external('fastly_async_io', 'select') declare function __kv_select(handles: usize, count: i32, timeout: i32, ready: usize): i32
@external('fastly_http_body', 'close') declare function __kv_close(body: i32): i32

@lazy const __kv_deadline = new StaticArray<i64>(PULSE_FASTLY_EFFECT_COUNT)
@lazy const __kv_dispatched = new StaticArray<bool>(PULSE_FASTLY_EFFECT_COUNT)
@lazy const __kv_list_limits = new StaticArray<i32>(PULSE_FASTLY_EFFECT_COUNT)
@lazy const __kv_list_prefixes = new Array<string>(PULSE_FASTLY_EFFECT_COUNT).fill('')
let __kv_request_deadline: i64 = -1;
// Host embedding seam, in monotonic nanoseconds; never exposed through ctx.
export function pulse_fastly_kv_request_deadline(deadline: i64): void { __kv_request_deadline = deadline; }
function __kv_clock(): i64 { return __kv_host_clock(); }
function __kv_host_clock(): i64 {
  const out = new StaticArray<i64>(1);
  return wasi_snapshot_preview1_clock_time_get(1, 1, changetype<usize>(out)) == 0 ? out[0] : -1;
}
function __kv_remaining(index: i32): i32 {
  const now = __kv_clock();
  if (now < 0) return -1;
  const remaining = __kv_deadline[index] - now;
  return remaining <= 0 ? 0 : i32((remaining + 999999) / 1000000);
}
function __kv_set(result: i32, key: string, value: i32): void { host_value_object_set(result, __pulse_fastly_string_value(key), value); }
function __kv_result(status: string, reason: string = ''): i32 {
  const result = host_value_object(); __kv_set(result, 'status', __pulse_fastly_string_value(status));
  if (reason.length) __kv_set(result, 'reason', __pulse_fastly_string_value(reason));
  return result;
}
function __kv_failure(index: i32, reason: string): i32 {
  const kind = __pulse_fastly_effect_kind(index);
  return __kv_result((kind == 15 || kind == 36) || kind == 23 ? 'failed' : __kv_dispatched[index] ? 'unknown' : kind == 22 ? 'not-deleted' : 'not-stored', reason);
}
function __kv_fail(index: i32, reason: string): void { __pulse_fastly_ready_effect(index, __kv_failure(index, reason)); }
function __kv_expired(index: i32): bool {
  const remaining = __kv_remaining(index);
  if (remaining > 0) return false;
  __kv_fail(index, remaining == 0 ? 'timeout' : 'unavailable'); return true;
}
// select readiness guarantees the corresponding I/O action will not block.
// Zero timeout means infinity in this ABI, so it must never be passed.
function __kv_ready(index: i32, handle: i32): i32 {
  const remaining = __kv_remaining(index); if (remaining <= 0) return remaining;
  const handles = new StaticArray<i32>(1), out = new StaticArray<i32>(1);
  handles[0] = handle; out[0] = -1;
  const status = __kv_select(changetype<usize>(handles), 1, remaining, changetype<usize>(out));
  const after = __kv_remaining(index); if (after <= 0) return after;
  if (status != 0) return -1;
  return out[0] == 0 ? 1 : out[0] == -1 ? 0 : -2;
}
function __kv_ready_failure(index: i32, ready: i32): i32 { return __kv_failure(index, ready == 0 ? 'timeout' : ready == -2 ? 'protocol' : 'transport'); }
function __kv_key(text: string): bool {
  if (text == ' ' || text == '\ufffe' || text == '\uffff') return false;
  if (!text.length || text.length > __KV_keyBytes || String.UTF8.byteLength(text) > __KV_keyBytes) return false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 32 || (c >= 127 && c <= 159)) return false;
    if (c >= 0xd800 && c <= 0xdbff) { if (++i >= text.length) return false; const next = text.charCodeAt(i); if (next < 0xdc00 || next > 0xdfff) return false; }
    else if (c >= 0xdc00 && c <= 0xdfff) return false;
  }
  // Fastly's exact-key restrictions; never normalize an application key.
  return text != '.' && text != '..' && !text.startsWith('.well-known/acme-challenge')
    && text.indexOf('./') < 0 && !text.endsWith('/.') && !text.endsWith('/..')
    && text.indexOf('#') < 0 && text.indexOf('?') < 0 && text.indexOf('^') < 0
    && text.indexOf('|') < 0 && text.indexOf(';') < 0 && text.indexOf('\n') < 0 && text.indexOf('\r') < 0;
}
function __kv_list_text(text: string, max: i32, empty: bool = false): bool {
  if ((!empty && !text.length) || text.length > max || String.UTF8.byteLength(text) > max) return false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 32 || (c >= 127 && c <= 159)) return false;
    if (c >= 0xd800 && c <= 0xdbff) { if (++i >= text.length) return false; const next = text.charCodeAt(i); if (next < 0xdc00 || next > 0xdfff) return false; }
    else if (c >= 0xdc00 && c <= 0xdfff) return false;
  }
  return true;
}
// ABI config: mode:u32, cursor:ptr/len, limit:u32, prefix:ptr/len.
// Strong is the explicit provider mode; it does not establish a page snapshot.
function __kv_list_config(index: i32, payload: __PulseFastlyValue, config: StaticArray<i32>): i32 {
  const options = __pulse_fastly_value(__pulse_fastly_payload_field(payload, 'options'));
  if (options.kind != PULSE_VALUE_OBJECT) return -1;
  for (let i = 0; i < options.keys.length; i++) if (options.keys[i] != 'limit' && options.keys[i] != 'prefix' && options.keys[i] != 'cursor') return -1;
  const limit = __pulse_fastly_value(__pulse_fastly_payload_field(options, 'limit'));
  if (limit.kind != PULSE_VALUE_NUMBER || !isFinite(limit.number) || limit.number < 1 || limit.number > __KV_listLimit || Math.floor(limit.number) != limit.number) return -1;
  config[3] = i32(limit.number); __kv_list_limits[index] = config[3]; __kv_list_prefixes[index] = '';
  let mask = 4;
  const prefix = __pulse_fastly_value(__pulse_fastly_payload_field(options, 'prefix'));
  if (prefix.kind != PULSE_VALUE_UNDEFINED) {
    if (prefix.kind != PULSE_VALUE_STRING || !__kv_list_text(prefix.text, __KV_keyBytes, true)) return -1;
    __kv_private(prefix.text); __kv_list_prefixes[index] = prefix.text;
    if (prefix.text.length) mask |= 8;
  }
  const cursor = __pulse_fastly_value(__pulse_fastly_payload_field(options, 'cursor'));
  if (cursor.kind != PULSE_VALUE_UNDEFINED) {
    if (cursor.kind != PULSE_VALUE_STRING || !__kv_list_text(cursor.text, __KV_cursorBytes)) return -2;
    __kv_private(cursor.text);
    mask |= 2;
  }
  return mask;
}
function __kv_token_valid(token: string): bool {
  if (token.length != 29 || !token.startsWith('fastly-kv-v1:')) return false;
  for (let i = 13; i < 29; i++) { const c = token.charCodeAt(i); if (!(c >= 48 && c <= 57) && !(c >= 97 && c <= 102)) return false; }
  return true;
}
function __kv_generation(token: string): u64 {
  let value: u64 = 0;
  for (let i = 13; i < 29; i++) { const c = token.charCodeAt(i); value = (value << 4) | u64(c <= 57 ? c - 48 : c - 87); }
  return value;
}
function __kv_token(value: u64): string {
  let text = 'fastly-kv-v1:';
  for (let i = 15; i >= 0; i--) text += '0123456789abcdef'.charAt(i32((value >> (i * 4)) & 15));
  return text;
}
function __kv_number(value: f64): string {
  const text = __pulse_fastly_number_string(value);
  // AS prints a trailing .0 for large integral f64s; JSON.stringify does not.
  // Count the portable serialized value budget, including this boundary case.
  return text.endsWith('.0') ? text.substring(0, text.length - 2) : text;
}
// KV-derived text (field names, values, lookup keys, prefixes, cursors and
// generations) is a complete quoted token, not a substring secret: a field named
// "id" or a value "acked" must not corrupt "considered", "invalidAcks", ordinary
// words or numeric metrics. It still masks every complete JSON string token.
function __kv_private(text: string): string {
  const encoded = __pulse_fastly_quote(text);
  __pulse_fastly_remember_secret(encoded, true);
  return encoded;
}
class __KvEncoder {
  reason: string = ''; entries: i32 = 0; bytes: i32 = 0;
  seen: Set<i32> = new Set<i32>(); parts: Array<string> | null;
  // Reads need the same validation and redaction walk, but no serialized output.
  constructor(materialize: bool = true) { this.parts = materialize ? new Array<string>() : null; }
  add(text: string): void { this.bytes += String.UTF8.byteLength(text); if (this.bytes > __KV_valueBytes) this.reason = 'too-large'; else if (this.parts !== null) this.parts!.push(text); }
  visit(handle: i32, depth: i32 = 0): void {
    if (this.reason.length) return;
    if (++this.entries > __KV_entries || depth > __KV_depth) { this.reason = 'too-large'; return; }
    const value = __pulse_fastly_value(handle);
    if (value.kind == PULSE_VALUE_NULL) this.add('null');
    else if (value.kind == PULSE_VALUE_BOOLEAN) this.add(value.boolean ? 'true' : 'false');
    else if (value.kind == PULSE_VALUE_STRING) this.add(__kv_private(value.text));
    else if (value.kind == PULSE_VALUE_NUMBER) { if (!isFinite(value.number)) this.reason = 'invalid-value'; else this.add(value.number == 0 ? '0' : __kv_number(value.number)); }
    else if (value.kind == PULSE_VALUE_ARRAY || value.kind == PULSE_VALUE_OBJECT) {
      if (this.seen.has(handle)) { this.reason = 'invalid-value'; return; } this.seen.add(handle);
      const object = value.kind == PULSE_VALUE_OBJECT; this.add(object ? '{' : '[');
      for (let i = 0; i < value.values.length && !this.reason.length; i++) {
        if (i) this.add(',');
        if (object) this.add(__kv_private(value.keys[i]) + ':');
        this.visit(value.values[i], depth + 1);
      }
      this.add(object ? '}' : ']');
    } else this.reason = 'invalid-value';
  }
  encode(handle: i32): string { this.visit(handle); return this.reason.length ? '' : this.parts!.join(''); }
}
function __pulse_fastly_kv_conditional_begin(index: i32, payload: __PulseFastlyValue): void {
  __kv_dispatched[index] = false;
  const start = __kv_clock(); if (start < 0) { __kv_fail(index, 'unavailable'); return; }
  __kv_deadline[index] = start + i64(__KV_timeoutMs) * 1000000;
  if (__kv_request_deadline >= 0 && __kv_request_deadline < __kv_deadline[index]) __kv_deadline[index] = __kv_request_deadline;
  const kind = __pulse_fastly_effect_kind(index), key = __pulse_fastly_value(__pulse_fastly_payload_field(payload, 'key'));
  let listConfig: StaticArray<i32> | null = null;
  let listMask = 0;
  if (__KV_HAS_LIST && kind == 23) {
    listConfig = new StaticArray<i32>(6);
    listMask = __kv_list_config(index, payload, listConfig!);
    if (listMask < 0) { __kv_fail(index, listMask == -2 ? 'invalid-cursor' : 'invalid-options'); return; }
  } else {
    if (key.kind != PULSE_VALUE_STRING || !__kv_key(key.text)) { __kv_fail(index, 'invalid-key'); return; }
    __kv_private(key.text);
  }
  let generation: u64 = 0;
  if (kind == 17) {
    const token = __pulse_fastly_value(__pulse_fastly_payload_field(payload, 'generation'));
    if (token.kind != PULSE_VALUE_STRING || !__kv_token_valid(token.text)) { __kv_fail(index, 'invalid-generation'); return; }
    __kv_private(token.text); generation = __kv_generation(token.text);
  }
  const expiring = __KV_HAS_EXPIRY && (kind == 29 || kind == 30);
  let seconds: u32 = 0;
  if (expiring) {
    const options = __pulse_fastly_value(__pulse_fastly_payload_field(payload, 'options'));
    if (options.kind != PULSE_VALUE_OBJECT || options.keys.length != 1 || options.keys[0] != 'ttl') {
      __kv_fail(index, 'invalid-options'); return;
    }
    const ttl = __pulse_fastly_value(options.values[0]);
    if (ttl.kind != PULSE_VALUE_NUMBER || !isFinite(ttl.number) || ttl.number < 1 ||
        ttl.number > 4294967295.0 || Math.floor(ttl.number) != ttl.number) {
      __kv_fail(index, 'invalid-ttl'); return;
    }
    seconds = u32(ttl.number);
  }
  let wire = '';
  if (__KV_HAS_WRITE && (kind == 16 || kind == 17 || expiring)) {
    const encoder = new __KvEncoder(); const json = encoder.encode(__pulse_fastly_payload_field(payload, 'value'));
    if (encoder.reason.length) { __kv_fail(index, encoder.reason); return; }
    // Immutable string snapshot exists before any binding/body/dispatch hostcall.
    wire = '{"__pulseKv":1,"value":' + json + '}';
    if (String.UTF8.byteLength(wire) > __KV_wireBytes) { __kv_fail(index, 'too-large'); return; }
  }
  if (__kv_expired(index)) return;
  const name = __pulse_fastly_utf8(__pulse_fastly_kv_store(index)), storeHandle = new StaticArray<i32>(1);
  // Check the clock after host calls even on failure. Dispatch alone
  // distinguishes a preparation timeout from an uncertain mutation.
  const openStatus = fastly_kv_store_open(changetype<usize>(name), name.byteLength, changetype<usize>(storeHandle));
  if (__kv_expired(index)) return;
  if (openStatus != 0) { __kv_fail(index, 'configuration'); return; }
  const keyBytes = __pulse_fastly_utf8(key.text), pending = new StaticArray<i32>(1); let status: i32;
  if (__KV_HAS_LIST && kind == 23) {
    const options = __pulse_fastly_value(__pulse_fastly_payload_field(payload, 'options'));
    const prefixBytes = __pulse_fastly_utf8(__kv_list_prefixes[index]);
    const cursor = __pulse_fastly_value(__pulse_fastly_payload_field(options, 'cursor'));
    const cursorBytes = __pulse_fastly_utf8(cursor.kind == PULSE_VALUE_STRING ? cursor.text : '');
    listConfig![1] = i32(changetype<usize>(cursorBytes)); listConfig![2] = cursorBytes.byteLength;
    listConfig![4] = i32(changetype<usize>(prefixBytes)); listConfig![5] = prefixBytes.byteLength;
    status = fastly_kv_store_list(storeHandle[0], listMask, changetype<usize>(listConfig!), changetype<usize>(pending));
  } else if (__KV_HAS_DELETE && kind == 22) {
    const config = new StaticArray<i32>(1);
    __kv_dispatched[index] = true;
    status = fastly_kv_store_delete(storeHandle[0], changetype<usize>(keyBytes), keyBytes.byteLength, 0, changetype<usize>(config), changetype<usize>(pending));
  } else if (__KV_HAS_READ && (kind == 15 || kind == 36)) {
    const config = new StaticArray<i32>(1);
    status = fastly_kv_store_lookup(storeHandle[0], changetype<usize>(keyBytes), keyBytes.byteLength, 0, changetype<usize>(config), changetype<usize>(pending));
  } else if (__KV_HAS_WRITE) {
    const body = new StaticArray<i32>(1), written = new StaticArray<i32>(1);
    status = fastly_http_body_new(changetype<usize>(body));
    if (__kv_expired(index)) { if (status == 0) __kv_close(body[0]); return; }
    if (status != 0) { __kv_fail(index, 'transport'); return; }
    const bytes = __pulse_fastly_utf8(wire);
    status = fastly_http_body_write(body[0], changetype<usize>(bytes), bytes.byteLength, 0, changetype<usize>(written));
    if (__kv_expired(index)) { __kv_close(body[0]); return; }
    if (status != 0 || written[0] != bytes.byteLength) { __kv_close(body[0]); __kv_fail(index, status != 0 ? 'transport' : 'protocol'); return; }
    const config = new StaticArray<u64>(4); // 32 zeroed bytes, including padding.
    // One KVInsertOptions record. ADD is a mode, independent of the TTL mask.
    if (kind == 16 || kind == 29) store<u32>(changetype<usize>(config), 1);
    if (expiring) store<u32>(changetype<usize>(config) + 16, seconds);
    if (kind == 17) store<u64>(changetype<usize>(config) + 24, generation);
    const mask = expiring ? 16 : kind == 17 ? 32 : 0;
    __kv_dispatched[index] = true; // Entry is the conservative mutation boundary.
    status = fastly_kv_store_insert(storeHandle[0], changetype<usize>(keyBytes), keyBytes.byteLength, body[0], mask, changetype<usize>(config), changetype<usize>(pending));
    // Insert takes ownership on success. On error the body may already be consumed;
    // best-effort close cannot turn uncertain acceptance into rejection.
    if (status != 0) __kv_close(body[0]);
  } else { __kv_fail(index, 'protocol'); return; }
  if (status != 0) {
    if (__kv_expired(index)) return;
    __kv_fail(index, kind == 23 && status == 2 && (listMask & 2) != 0 ? 'invalid-cursor' : 'transport'); return;
  }
  __pulse_fastly_pending[index] = pending[0]; __pulse_fastly_pending_mode[index] = PULSE_FASTLY_PENDING_ASYNC;
}
function __kv_utf8(data: Uint8Array, length: i32): bool {
  for (let i = 0; i < length;) {
    const c = data[i++]; if (c <= 127) continue;
    const count = c >= 194 && c <= 223 ? 1 : c >= 224 && c <= 239 ? 2 : c >= 240 && c <= 244 ? 3 : -1;
    if (count < 0 || i + count > length) return false;
    const second = data[i];
    if ((c == 224 && second < 160) || (c == 237 && second > 159) || (c == 240 && second < 144) || (c == 244 && second > 143)) return false;
    for (let j = 0; j < count; j++) { const next = data[i++]; if (next < 128 || next > 191) return false; }
  }
  return true;
}
// Each read is synchronous through owned-string decoding and parsing. Parallel
// effects enter their waits serially; no result or pending hostcall owns this
// scratch buffer. Only the written prefix is inspected, including after errors.
@lazy let __kv_read_buffer: Uint8Array | null = null;
// Keep the borrowed scratch buffer separate from bodies held across awaits.
// Limit the sum of live snapshots, even for a parallel group or repeated site.
let __kv_byte_total: i32 = 0;
function __kv_read(index: i32, body: i32, generation: u64): i32 {
  const binary = __KV_HAS_BYTES && __pulse_fastly_effect_kind(index) == 36;
  const isList = __KV_HAS_LIST && __pulse_fastly_effect_kind(index) == 23;
  const max = binary ? __KV_valueBytes - __kv_byte_total : isList ? __KV_envelopeBytes : __KV_wireBytes;
  // A short list fits in the point-read scratch space. Reserving the
  // entire envelope up front can trap a fixed-memory linked guest even
  // for an empty page. Grow only after actually filling the first buffer.
  if (__kv_read_buffer === null) __kv_read_buffer = new Uint8Array(__KV_wireBytes + 1);
  let buffer = __kv_read_buffer!;
  const written = new StaticArray<i32>(1); let count = 0;
  while (true) {
    const ready = __kv_ready(index, body); if (ready <= 0) return __kv_ready_failure(index, ready);
    if (__KV_HAS_LIST && count == buffer.length) {
      const expanded = new Uint8Array(max + 1);
      expanded.set(buffer);
      __kv_read_buffer = buffer = expanded;
    }
    // A subsequent point read can reuse an expanded list buffer, but must
    // still stop at its own first excess byte.
    const capacity = min<i32>(buffer.length, max + 1) - count;
    written[0] = 0;
    const status = fastly_http_body_read(body, buffer.dataStart + count, capacity, changetype<usize>(written));
    const left = __kv_remaining(index); if (left <= 0) return __kv_failure(index, left == 0 ? 'timeout' : 'unavailable');
    if (status != 0) return __kv_failure(index, 'transport');
    if (written[0] < 0 || written[0] > capacity) return __kv_failure(index, 'protocol');
    if (!written[0]) break;
    count += written[0]; if (count > max) return __kv_failure(index, 'too-large');
  }
  if (binary) {
    const bytes = buffer.slice(0, count);
    const body = host_value_object();
    __pulse_fastly_value(body).binaryBody = bytes;
    __kv_set(body, 'byteLength', host_value_number(f64(count)));
    if (!__kv_byte_digest(bytes, body)) return __kv_failure(index, 'unavailable');
    const left = __kv_remaining(index);
    if (left <= 0) return __kv_failure(index, left == 0 ? 'timeout' : 'unavailable');
    const found = __kv_result('found'), version = __kv_token(generation);
    __kv_private(version);
    __kv_set(found, 'generation', __pulse_fastly_string_value(version));
    __kv_set(found, 'value', body);
    __pulse_fastly_deep_freeze(found);
    __kv_byte_total += count;
    return found;
  }
  if (!__kv_utf8(buffer, count)) return __kv_failure(index, 'protocol');
  const parser = new __PulseJsonParser(String.UTF8.decodeUnsafe(buffer.dataStart, count, false), true), parsed = parser.parse();
  if (parser.failed || parsed <= 0) return __kv_failure(index, parser.tooLarge ? 'too-large' : 'protocol');
  const outer = __pulse_fastly_value(parsed);
  if (isList) return __kv_list_result(index, outer);
  if (outer.kind != PULSE_VALUE_OBJECT || outer.keys.length != 2 || __pulse_fastly_find(outer, '__pulseKv') < 0 || __pulse_fastly_find(outer, 'value') < 0) return __kv_failure(index, 'protocol');
  const marker = __pulse_fastly_value(__pulse_fastly_payload_field(outer, '__pulseKv'));
  if (marker.kind != PULSE_VALUE_NUMBER || marker.number != 1) return __kv_failure(index, 'protocol');
  const value = __pulse_fastly_payload_field(outer, 'value'), encoder = new __KvEncoder(false); encoder.visit(value);
  if (encoder.reason.length) return __kv_failure(index, encoder.reason);
  const remaining = __kv_remaining(index); if (remaining <= 0) return __kv_failure(index, remaining == 0 ? 'timeout' : 'unavailable');
  const result = __kv_result('found'), token = __kv_token(generation); __kv_private(token);
  __kv_set(result, 'generation', __pulse_fastly_string_value(token)); __kv_set(result, 'value', value);
  __pulse_fastly_deep_freeze(result); return result;
}
function __kv_list_result(index: i32, outer: __PulseFastlyValue): i32 {
  if (outer.kind != PULSE_VALUE_OBJECT || outer.keys.length != 2 || __pulse_fastly_find(outer, 'data') < 0 || __pulse_fastly_find(outer, 'meta') < 0) return __kv_failure(index, 'protocol');
  const data = __pulse_fastly_value(__pulse_fastly_payload_field(outer, 'data')), meta = __pulse_fastly_value(__pulse_fastly_payload_field(outer, 'meta'));
  if (data.kind != PULSE_VALUE_ARRAY || data.values.length > __kv_list_limits[index] || meta.kind != PULSE_VALUE_OBJECT) return __kv_failure(index, 'protocol');
  for (let i = 0; i < meta.keys.length; i++) if (meta.keys[i] != 'limit' && meta.keys[i] != 'prefix' && meta.keys[i] != 'next_cursor' && meta.keys[i] != 'consistency') return __kv_failure(index, 'protocol');
  const limit = __pulse_fastly_value(__pulse_fastly_payload_field(meta, 'limit'));
  if (limit.kind != PULSE_VALUE_NUMBER || limit.number != __kv_list_limits[index]) return __kv_failure(index, 'protocol');
  const prefix = __pulse_fastly_value(__pulse_fastly_payload_field(meta, 'prefix'));
  if (prefix.kind != PULSE_VALUE_UNDEFINED && prefix.kind != PULSE_VALUE_NULL && (prefix.kind != PULSE_VALUE_STRING || prefix.text != __kv_list_prefixes[index])) return __kv_failure(index, 'protocol');
  const consistency = __pulse_fastly_value(__pulse_fastly_payload_field(meta, 'consistency'));
  if (consistency.kind != PULSE_VALUE_UNDEFINED && consistency.kind != PULSE_VALUE_NULL && (consistency.kind != PULSE_VALUE_STRING || consistency.text != 'strong')) return __kv_failure(index, 'protocol');
  const keys = host_value_array(), seen = new Set<string>();
  for (let i = 0; i < data.values.length; i++) {
    const key = __pulse_fastly_value(data.values[i]);
    if (key.kind != PULSE_VALUE_STRING || !__kv_list_text(key.text, __KV_keyBytes) || !key.text.startsWith(__kv_list_prefixes[index]) || seen.has(key.text)) return __kv_failure(index, 'protocol');
    seen.add(key.text); __kv_private(key.text); host_value_array_push(keys, data.values[i]);
  }
  const cursor = __pulse_fastly_value(__pulse_fastly_payload_field(meta, 'next_cursor'));
  if (cursor.kind != PULSE_VALUE_UNDEFINED && cursor.kind != PULSE_VALUE_NULL && (cursor.kind != PULSE_VALUE_STRING || !__kv_list_text(cursor.text, __KV_cursorBytes))) return __kv_failure(index, 'protocol');
  if (cursor.kind == PULSE_VALUE_STRING) __kv_private(cursor.text);
  const remaining = __kv_remaining(index); if (remaining <= 0) return __kv_failure(index, remaining == 0 ? 'timeout' : 'unavailable');
  const result = __kv_result('listed'); __kv_set(result, 'keys', keys);
  __kv_set(result, 'cursor', cursor.kind == PULSE_VALUE_STRING ? __pulse_fastly_string_value(cursor.text) : host_value_null());
  return result;
}
function __kv_wait(index: i32): i32 {
  if (__pulse_fastly_pending_mode[index] == PULSE_FASTLY_PENDING_READY) return __pulse_fastly_wait_ready(index);
  const pending = __pulse_fastly_pending[index];
  __pulse_fastly_pending_mode[index] = PULSE_FASTLY_PENDING_NONE; __pulse_fastly_pending[index] = 0; __pulse_fastly_payloads[index] = 0;
  // No KV cancel hostcall exists. An expired pending handle is left to invocation
  // teardown; never call an unready wait just to drain it, and never retry.
  const ready = __kv_ready(index, pending); if (ready <= 0) return __kv_ready_failure(index, ready);
  const error = new StaticArray<i32>(1), kind = __pulse_fastly_effect_kind(index);
  if ((__KV_HAS_WRITE || __KV_HAS_DELETE) && kind != 15 && kind != 36 && kind != 23) {
    const status = __KV_HAS_DELETE && kind == 22 ? fastly_kv_store_delete_wait(pending, changetype<usize>(error)) : __KV_HAS_WRITE ? fastly_kv_store_insert_wait(pending, changetype<usize>(error)) : 1;
    const remaining = __kv_remaining(index); if (remaining <= 0) return __kv_failure(index, remaining == 0 ? 'timeout' : 'unavailable');
    if (status != 0) return __kv_failure(index, 'transport');
    if (kind == 22 && (error[0] == 1 || error[0] == 3)) return __kv_result(error[0] == 1 ? 'deleted' : 'not-found');
    if (error[0] == 1) return __kv_result('stored');
    if (((kind == 16 || kind == 29 || kind == 17) && error[0] == 4) || (kind == 17 && error[0] == 3)) return __kv_result('conflict');
    if (error[0] == 2 || error[0] == 5 || error[0] == 7) return __kv_result(kind == 22 ? 'not-deleted' : 'not-stored', error[0] == 2 ? 'rejected' : error[0] == 5 ? 'too-large' : 'throttled');
    return __kv_failure(index, error[0] == 6 ? 'unavailable' : 'protocol');
  }
  const body = new StaticArray<i32>(1), metadata = new Uint8Array(2000), written = new StaticArray<i32>(1), generation = new StaticArray<u64>(1);
  const status = __KV_HAS_LIST && kind == 23 ? fastly_kv_store_list_wait(pending, changetype<usize>(body), changetype<usize>(error)) : __KV_HAS_READ ? fastly_kv_store_lookup_wait_v2(pending, changetype<usize>(body), metadata.dataStart, metadata.length, changetype<usize>(written), changetype<usize>(generation), changetype<usize>(error)) : 1;
  // The wait can consume the remaining budget. Only a successful wait
  // transfers a body, which we must release even if its metadata is unusable.
  const acquired = status == 0 && error[0] == 1;
  const left = __kv_remaining(index);
  if (left <= 0) {
    if (acquired) __kv_close(body[0]);
    return __kv_failure(index, left == 0 ? 'timeout' : 'unavailable');
  }
  if (!acquired) {
    if (status != 0) return __kv_failure(index, 'transport');
    if (error[0] == 3 && (kind == 15 || kind == 36)) return __kv_result('not-found');
    if (error[0] == 2 && kind == 23) return __kv_failure(index, 'invalid-cursor');
    return __kv_failure(index, error[0] == 5 ? 'too-large' : error[0] == 6 ? 'unavailable' : error[0] == 7 ? 'throttled' : 'protocol');
  }
  const result = written[0] < 0 || written[0] > metadata.length ? __kv_failure(index, 'protocol') : __kv_read(index, body[0], generation[0]);
  __kv_close(body[0]); return result;
}

function __pulse_fastly_kv_conditional_wait(index: i32): i32 {
  const result = __kv_wait(index);
  if (__KV_HAS_LIST) { __kv_list_prefixes[index] = ''; __kv_list_limits[index] = 0; }
  __pulse_fastly_deep_freeze(result); return result;
}
