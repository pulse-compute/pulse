// S3 owns exact-key encoding, SigV4 composition and strict byte interpretation.
// Crypto supplies the selected digest/MAC exports. Providers supply credentials,
// time and transport; none of those authorities are application imports.
function __pulse_s3_bytes(text: string): Uint8Array { return Uint8Array.wrap(String.UTF8.encode(text, false)) }
function __pulse_s3_scalar(text: string, controls: bool = false): bool {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (controls && (c < 32 || (c >= 127 && c <= 159))) return false;
    if (c >= 0xd800 && c <= 0xdbff) {
      if (++i >= text.length) return false;
      const low = text.charCodeAt(i);
      if (low < 0xdc00 || low > 0xdfff) return false;
    } else if (c >= 0xdc00 && c <= 0xdfff) return false;
  }
  return true;
}
function __pulse_s3_key(key: string): string | null {
  if (!key.length || !__pulse_s3_scalar(key, true)) return null;
  const segments = key.split('/');
  for (let i = 0; i < segments.length; i++) if (segments[i] == '.' || segments[i] == '..') return null;
  const bytes = __pulse_s3_bytes(key);
  if (bytes.length > 1024) return null;
  const alphabet = '0123456789ABCDEF'; let output = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if ((b >= 65 && b <= 90) || (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b == 45 || b == 46 || b == 95 || b == 126 || b == 47) output += String.fromCharCode(b);
    else output += '%' + alphabet.charAt(b >> 4) + alphabet.charAt(b & 15);
  }
  return output;
}
function __pulse_s3_utf8_valid(bytes: Uint8Array): bool {
  for (let i = 0; i < bytes.length;) {
    const lead = bytes[i++]; if (lead < 128) continue;
    let count = 0, minimum = 128, maximum = 191;
    if (lead >= 194 && lead <= 223) count = 1;
    else if (lead >= 224 && lead <= 239) { count = 2; if (lead == 224) minimum = 160; if (lead == 237) maximum = 159; }
    else if (lead >= 240 && lead <= 244) { count = 3; if (lead == 240) minimum = 144; if (lead == 244) maximum = 143; }
    else return false;
    if (i + count > bytes.length || i32(bytes[i]) < minimum || i32(bytes[i]) > maximum) return false;
    i++; for (let n = 1; n < count; n++, i++) if (bytes[i] < 128 || bytes[i] > 191) return false;
  }
  return true;
}
function __pulse_s3_hex(bytes: Uint8Array): string {
  const alphabet = '0123456789abcdef', output = new Uint8Array(bytes.length * 2);
  for (let i = 0; i < bytes.length; i++) {
    output[i * 2] = u8(alphabet.charCodeAt(bytes[i] >> 4));
    output[i * 2 + 1] = u8(alphabet.charCodeAt(bytes[i] & 15));
  }
  return String.UTF8.decodeUnsafe(output.dataStart, output.length, false);
}
function __pulse_s3_sha(bytes: Uint8Array): Uint8Array {
  const output = new Uint8Array(32);
  if (pulse_crypto_sha256_bytes_v1(i32(bytes.dataStart), bytes.length, i32(output.dataStart), 32) != 1) unreachable();
  return output;
}
function __pulse_s3_mac(key: Uint8Array, text: string): Uint8Array {
  const data = __pulse_s3_bytes(text), output = new Uint8Array(32);
  const status = pulse_crypto_hmac_sha256_bytes_v1(i32(key.dataStart), key.length, i32(data.dataStart), data.length, i32(output.dataStart), 32);
  key.fill(0);
  if (status != 1) unreachable();
  return output;
}
function __pulse_s3_ascii(text: string, max: i32): bool {
  if (!text.length || text.length > max) return false;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) < 33 || text.charCodeAt(i) > 126) return false;
  return true;
}
function __pulse_s3_credentials(id: string, secret: string, token: string): bool {
  return __pulse_s3_ascii(id, 256) && __pulse_s3_scalar(secret) && secret.length > 0 && __pulse_s3_bytes(secret).length <= 4096
    && secret.indexOf('\r') < 0 && secret.indexOf('\n') < 0 && (!token.length || __pulse_s3_ascii(token, 4096));
}
function __pulse_s3_pad(value: i32, digits: i32): string { return value.toString().padStart(digits, '0') }
function __pulse_s3_date(seconds: i64): string {
  if (seconds < 0 || seconds > 253402300799) return '';
  // Gregorian civil date from Unix days, bounded to years 1970..9999.
  const z = i32(seconds / 86400) + 719468, era = z / 146097, doe = z - era * 146097;
  const yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  let year = yoe + era * 400;
  const doy = doe - (365 * yoe + yoe / 4 - yoe / 100), mp = (5 * doy + 2) / 153;
  const day = doy - (153 * mp + 2) / 5 + 1, month = mp + (mp < 10 ? 3 : -9);
  if (month <= 2) year++;
  return __pulse_s3_pad(year, 4) + __pulse_s3_pad(month, 2) + __pulse_s3_pad(day, 2) + 'T'
    + __pulse_s3_pad(i32(seconds / 3600 % 24), 2) + __pulse_s3_pad(i32(seconds / 60 % 60), 2) + __pulse_s3_pad(i32(seconds % 60), 2) + 'Z';
}
class __PulseS3Signature {
  date: string = ''; digest: string = ''; authorization: string = '';
}
function __pulse_s3_sign(method: string, path: string, host: string, region: string, id: string, secret: string, token: string, seconds: i64, body: Uint8Array, contentType: string, range: string = '', ifNoneMatch: string = '', query: string = '', uploadLength: i32 = -1, payloadHash: string = '', copySource: string = '', copyTag: string = ''): __PulseS3Signature {
  const result = new __PulseS3Signature(); result.date = __pulse_s3_date(seconds);
  result.digest = payloadHash.length ? payloadHash : uploadLength >= 0 ? 'UNSIGNED-PAYLOAD' : __pulse_s3_hex(__pulse_s3_sha(body));
  const names = (uploadLength >= 0 ? 'content-length;' : '') + (contentType.length ? 'content-type;' : '') + 'host;' + (ifNoneMatch.length ? 'if-none-match;' : '') + (range.length ? 'range;' : '') + 'x-amz-content-sha256;' +
    (copySource.length ? 'x-amz-copy-source;x-amz-copy-source-if-match;' : '') + 'x-amz-date' +
    (payloadHash.length ? ';x-amz-meta-sha256' : '') + (token.length ? ';x-amz-security-token' : '');
  const headers = (uploadLength >= 0 ? 'content-length:' + uploadLength.toString() + '\n' : '') + (contentType.length ? 'content-type:' + __pulse_s3_header_spaces(contentType) + '\n' : '') + 'host:' + host + '\n' + (ifNoneMatch.length ? 'if-none-match:' + ifNoneMatch + '\n' : '') + (range.length ? 'range:' + range + '\n' : '') + 'x-amz-content-sha256:' + result.digest + '\n'
    + (copySource.length ? 'x-amz-copy-source:' + copySource + '\nx-amz-copy-source-if-match:' + copyTag + '\n' : '')
    + 'x-amz-date:' + result.date + '\n'
    + (payloadHash.length ? 'x-amz-meta-sha256:' + payloadHash + '\n' : '')
    + (token.length ? 'x-amz-security-token:' + token + '\n' : '');
  const canonical = method + '\n' + path + '\n' + query + '\n' + headers + '\n' + names + '\n' + result.digest;
  const day = result.date.slice(0, 8), scope = day + '/' + region + '/s3/aws4_request';
  const toSign = 'AWS4-HMAC-SHA256\n' + result.date + '\n' + scope + '\n' + __pulse_s3_hex(__pulse_s3_sha(__pulse_s3_bytes(canonical)));
  let key = __pulse_s3_mac(__pulse_s3_bytes('AWS4' + secret), day);
  key = __pulse_s3_mac(key, region); key = __pulse_s3_mac(key, 's3'); key = __pulse_s3_mac(key, 'aws4_request');
  const signature = __pulse_s3_mac(key, toSign);
  result.authorization = 'AWS4-HMAC-SHA256 Credential=' + id + '/' + scope + ', SignedHeaders=' + names + ', Signature=' + __pulse_s3_hex(signature);
  signature.fill(0); return result;
}
function __pulse_s3_status_reason(status: i32): string {
  if (status == 401 || status == 403) return 'not-authorized';
  if (status == 429) return 'throttled'; if (status == 408) return 'timeout';
  if (status >= 500 && status <= 599) return 'unavailable'; return 'protocol';
}

function __pulse_s3_header_spaces(text: string): string {
  let output = '', space = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (c != ' ' || !space) output += c;
    space = c == ' ';
  }
  return output;
}

// Canonical decimal/range validation shared by Native body transports.
function __pulse_s3_decimal(value: string): f64 {
  if (!value.length || (value.length > 1 && value.charCodeAt(0) == 48)) return -1;
  let result: f64 = 0;
  for (let i = 0; i < value.length; i++) {
    const digit = value.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return -1;
    result = result * 10 + digit;
    if (result > 9007199254740991) return -1;
  }
  return result;
}
function __pulse_s3_body_range(status: i32, length: f64, contentRange: string, range: string, conditional: bool): bool {
  if (status == 304 && !conditional) return false;
  if (status == 206) {
    if (!range.length || !contentRange.startsWith('bytes ')) return false;
    const parts = contentRange.slice(6).split('/'), request = range.slice(6).split('-');
    if (parts.length != 2 || request.length != 2) return false;
    const interval = parts[0].split('-'); if (interval.length != 2) return false;
    const start = __pulse_s3_decimal(interval[0]), end = __pulse_s3_decimal(interval[1]), total = __pulse_s3_decimal(parts[1]);
    return start >= 0 && total >= 0 && start == __pulse_s3_decimal(request[0])
      && end == Math.min(__pulse_s3_decimal(request[1]), total - 1) && end >= start && length == end - start + 1;
  }
  if (status == 416) {
    if (!range.length || !contentRange.startsWith('bytes */')) return false;
    const total = __pulse_s3_decimal(contentRange.slice(8));
    return total >= 0 && __pulse_s3_decimal(range.slice(6).split('-')[0]) >= total;
  }
  return !contentRange.length && (status == 200 || status == 304 || status == 404 || status == 412);
}

function __pulse_s3_digest_valid(s: string): bool {
  if (s.length != 64) return false;
  for (let i = 0; i < 64; i++) {
    const c = s.charCodeAt(i);
    if (!(c >= 48 && c <= 57 || c >= 97 && c <= 102)) return false;
  }
  return true;
}
function __pulse_s3_strong_tag(s: string): bool {
  if (s.length < 3 || s.length > 1024 || s.charCodeAt(0) != 34 || s.charCodeAt(s.length - 1) != 34) return false;
  for (let i = 1; i < s.length - 1; i++) {
    const c = s.charCodeAt(i);
    if (c < 33 || c > 126 || c == 34) return false;
  }
  return true;
}
function __pulse_s3_ticket_valid(key: string, prefix: string, mime: string): bool {
  if (!prefix.length || !key.startsWith(prefix) || key.length <= prefix.length || key.length > prefix.length + 128) return false;
  for (let i = prefix.length; i < key.length; i++) {
    const c = key.charCodeAt(i);
    if (!(c >= 48 && c <= 57 || c >= 65 && c <= 90 || c >= 97 && c <= 122 || c == 45 || c == 95)) return false;
  }
  if (mime.length < 3 || mime.length > 128) return false;
  let slash = false;
  for (let i = 0; i < mime.length; i++) {
    const c = mime.charCodeAt(i);
    if (c == 47 && !slash && i > 0 && i + 1 < mime.length) slash = true;
    else if (!(c >= 48 && c <= 57 || c >= 97 && c <= 122 || c == 43 || c == 45 || c == 46)) return false;
  }
  return slash;
}
