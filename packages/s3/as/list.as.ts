// S3-owned bounded ListObjectsV2 protocol. Providers supply transport only.
class __PulseS3ListOptions { prefix: string = ''; continuationToken: string = ''; maxKeys: i32 = 100 }
class __PulseS3ListEntry { key: string = ''; byteLength: f64 = 0; etag: string | null = null }
class __PulseS3ListPage { entries: Array<__PulseS3ListEntry> = []; isTruncated: bool = false; nextContinuationToken: string | null = null }
function __pulse_s3_query_encode(text: string): string {
  const data = __pulse_s3_bytes(text), alphabet = '0123456789ABCDEF';
  const out = new Uint8Array(data.length * 3); let n = 0;
  for (let i = 0; i < data.length; i++) { const b = data[i];
    if (b >= 65 && b <= 90 || b >= 97 && b <= 122 || b >= 48 && b <= 57 || b == 45 || b == 46 || b == 95 || b == 126) out[n++] = b;
    else { out[n++] = 37; out[n++] = u8(alphabet.charCodeAt(b >> 4)); out[n++] = u8(alphabet.charCodeAt(b & 15)); }
  }
  return String.UTF8.decodeUnsafe(out.dataStart, n, false);
}
function __pulse_s3_list_scalar(text: string, max: i32): bool { return text.length <= max && __pulse_s3_scalar(text, true) && __pulse_s3_bytes(text).length <= max }
function __pulse_s3_list_query(options: __PulseS3ListOptions): string {
  return (options.continuationToken.length ? 'continuation-token=' + __pulse_s3_query_encode(options.continuationToken) + '&' : '')
    + 'encoding-type=url&list-type=2&max-keys=' + options.maxKeys.toString() + '&prefix=' + __pulse_s3_query_encode(options.prefix);
}
function __pulse_s3_hex_digit(c: i32): i32 { return c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1 }
function __pulse_s3_url_decode(text: string): string | null {
  const input = __pulse_s3_bytes(text), data = new Uint8Array(input.length); let n = 0;
  for (let i = 0; i < input.length; i++) {
    if (input[i] != 37) { data[n++] = input[i]; continue; }
    if (i + 2 >= input.length) return null;
    const a = __pulse_s3_hex_digit(input[++i]), b = __pulse_s3_hex_digit(input[++i]);
    if (a < 0 || b < 0) return null; data[n++] = u8(a * 16 + b);
  }
  const bytes = data.subarray(0, n);
  return __pulse_s3_utf8_valid(bytes) ? String.UTF8.decodeUnsafe(bytes.dataStart, bytes.length, false) : null;
}
function __pulse_s3_xml_char(c: i32): bool { return c == 9 || c == 10 || c == 13 || c >= 32 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff) && c != 0xfffe && c != 0xffff }
// Decode a single raw text range. Every entity consumes more UTF-16 units
// than it emits. References must terminate before the next markup boundary.
function __pulse_s3_xml_text(text: string, start: i32, end: i32, out: Uint16Array, n: i32): i32 {
  for (let i = start; i < end; i++) {
    const c = text.charCodeAt(i);
    if (c == 93 && text.startsWith(']]>', i)) return -1;
    if (c != 38) { out[n++] = u16(c); continue; }
    if (text.startsWith('&amp;', i)) { out[n++] = 38; i += 4; continue; }
    if (text.startsWith('&lt;', i)) { out[n++] = 60; i += 3; continue; }
    if (text.startsWith('&gt;', i)) { out[n++] = 62; i += 3; continue; }
    if (text.startsWith('&quot;', i)) { out[n++] = 34; i += 5; continue; }
    if (text.startsWith('&apos;', i)) { out[n++] = 39; i += 5; continue; }
    if (text.charCodeAt(i + 1) != 35) return -1;
    const semi = text.indexOf(';', i + 2);
    if (semi < 0 || semi >= end || semi - i > 12) return -1;
    const hex = text.charCodeAt(i + 2) == 120, digits = i + (hex ? 3 : 2);
    if (digits >= semi) return -1;
    let code = 0;
    for (let j = digits; j < semi; j++) {
      const digit = hex ? __pulse_s3_hex_digit(text.charCodeAt(j)) : text.charCodeAt(j) - 48;
      if (digit < 0 || digit >= (hex ? 16 : 10)) return -1;
      code = code * (hex ? 16 : 10) + digit;
      if (code > 0x10ffff) return -1;
    }
    if (!__pulse_s3_xml_char(code)) return -1;
    if (code < 0x10000) out[n++] = u16(code);
    else { code -= 0x10000; out[n++] = u16(0xd800 + (code >> 10)); out[n++] = u16(0xdc00 + (code & 1023)); }
    i = semi;
  }
  return n;
}
class __PulseS3XmlNode {
  name: string; text: string = ''; children: Array<__PulseS3XmlNode> = []; valid: bool = true;
  constructor(name: string) { this.name = name }
  hasError(): bool {
    for (let i = 0; i < this.children.length; i++) {
      const name = this.children[i].name;
      if (name == 'Error' || name == 'Code') return true;
    }
    return false;
  }
  field(name: string, required: bool = true): string | null {
    let result: string | null = null;
    for (let i = 0; i < this.children.length; i++) if (this.children[i].name == name) {
      if (result !== null || this.children[i].children.length) { this.valid = false; return null; }
      result = this.children[i].text;
    }
    if (required && result === null) this.valid = false;
    return result;
  }
}
function __pulse_s3_xml_name(text: string): bool {
  if (!text.length) return false;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); if (!(c >= 65 && c <= 90 || c >= 97 && c <= 122 || i > 0 && c >= 48 && c <= 57)) return false; }
  return true;
}
// Only the four XML S characters separate markup. Do not use Unicode trim.
function __pulse_s3_xml_space(c: i32): bool { return c == 32 || c == 9 || c == 10 || c == 13; }
function __pulse_s3_xml_spaces(text: string): bool {
  for (let i = 0; i < text.length; i++) if (!__pulse_s3_xml_space(text.charCodeAt(i))) return false;
  return true;
}
function __pulse_s3_xml_declaration(text: string): bool {
  // XML declaration attributes are fixed and quoted; no entity expansion.
  let i = 5, version = false, encoding = false, standalone = false;
  while (i < text.length - 2) {
    if (!__pulse_s3_xml_space(text.charCodeAt(i))) return false;
    while (i < text.length - 2 && __pulse_s3_xml_space(text.charCodeAt(i))) i++;
    if (i == text.length - 2) break;
    const eq = text.indexOf('=', i); if (eq < 0) return false;
    const name = text.slice(i, eq), quote = text.charAt(eq + 1); if (quote != '"' && quote != "'") return false;
    const end = text.indexOf(quote, eq + 2); if (end < 0) return false; const value = text.slice(eq + 2, end);
    if (name == 'version' && !version && !encoding && !standalone && value == '1.0') version = true;
    else if (name == 'encoding' && version && !encoding && !standalone && value.toUpperCase() == 'UTF-8') encoding = true;
    else if (name == 'standalone' && version && !standalone && (value == 'yes' || value == 'no')) standalone = true;
    else return false;
    i = end + 1;
  }
  return version && i == text.length - 2;
}
function __pulse_s3_xml_tree(input: string, expected: string = 'ListBucketResult'): __PulseS3XmlNode | null {
  if (!__pulse_s3_scalar(input) || __pulse_s3_bytes(input).length > 2097152) return null;
  for (let n = 0; n < input.length; n++) { const c = input.charCodeAt(n); if (c < 32 && c != 9 && c != 10 && c != 13 || c == 0xfffe || c == 0xffff) return null; }
  const text = input.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  let i = text.charCodeAt(0) == 0xfeff ? 1 : 0;
  if (text.slice(i, i + 5) == '<?xml') {
    const end = text.indexOf('?>', i); if (end < 0 || !__pulse_s3_xml_declaration(text.slice(i, end + 2))) return null; i = end + 2;
  }
  const stack = new Array<__PulseS3XmlNode>(); let root: __PulseS3XmlNode | null = null, count = 0;
  // Comments can split a scalar many times without consuming the node limit.
  // Reuse one document-sized buffer and emit a run only at an element tag.
  const units = new Uint16Array(text.length); let used = 0;
  while (i < text.length) {
    if (text.charCodeAt(i) != 60) {
      const next = text.indexOf('<', i), end = next < 0 ? text.length : next;
      if (stack.length) {
        used = __pulse_s3_xml_text(text, i, end, units, used);
        if (used < 0) return null;
      } else {
        for (let j = i; j < end; j++) if (!__pulse_s3_xml_space(text.charCodeAt(j))) return null;
      }
      i = end; continue;
    }
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('--', i + 4); if (end < 0 || text.charCodeAt(end + 2) != 62) return null;
      i = end + 3; continue;
    }
    if (used > 0) {
      // Scalar fields have exactly one run. For parents, retain any evidence
      // of non-whitespace mixed text without concatenating runs across children.
      const parent = stack[stack.length - 1], run = String.UTF16.decodeUnsafe(units.dataStart, used * 2);
      if (!parent.children.length || !__pulse_s3_xml_spaces(run)) parent.text = run;
      used = 0;
    }
    const end = text.indexOf('>', i + 1); if (end < 0) return null;
    const tag = text.slice(i + 1, end); i = end + 1;
    const closing = tag.charAt(0) == '/', closed = !closing && tag.endsWith('/');
    let last = tag.length - (closed ? 1 : 0);
    while (last > 0 && __pulse_s3_xml_space(tag.charCodeAt(last - 1))) last--;
    if (closing) {
      const name = tag.slice(1, last);
      if (!__pulse_s3_xml_name(name) || !stack.length || stack.pop().name != name) return null;
      continue;
    }
    let split = 0; while (split < last && !__pulse_s3_xml_space(tag.charCodeAt(split))) split++;
    const name = tag.slice(0, split);
    while (split < last && __pulse_s3_xml_space(tag.charCodeAt(split))) split++;
    const attr = tag.slice(split, last);
    if (!__pulse_s3_xml_name(name) || attr.length && (stack.length > 0 || attr != 'xmlns="http://s3.amazonaws.com/doc/2006-03-01/"' && attr != "xmlns='http://s3.amazonaws.com/doc/2006-03-01/'") || ++count > 16016 || stack.length >= 8) return null;
    const node = new __PulseS3XmlNode(name);
    if (stack.length) stack[stack.length - 1].children.push(node); else { if (root !== null) return null; root = node; }
    if (!closed) stack.push(node);
  }
  if (stack.length || root === null || root.name != expected || !__pulse_s3_xml_spaces(root.text)) return null;
  return root;
}
function __pulse_s3_parse_list(text: string, options: __PulseS3ListOptions, bucket: string): __PulseS3ListPage | null {
  const root = __pulse_s3_xml_tree(text); if (root === null) return null;
  const name = root.field('Name'), encoding = root.field('EncodingType'), prefix = root.field('Prefix'), max = root.field('MaxKeys');
  if (name !== bucket || encoding !== 'url' || prefix === null || __pulse_s3_url_decode(prefix) !== options.prefix || max === null || __pulse_s3_decimal(max) != f64(options.maxKeys)) return null;
  const echo = root.field('ContinuationToken', false);
  if (!root.valid || root.hasError() || echo !== null && (!echo.length || echo != options.continuationToken)) return null;
  const trunc = root.field('IsTruncated'), token = root.field('NextContinuationToken', false), count = root.field('KeyCount');
  if (trunc != 'true' && trunc != 'false' || trunc == 'true' && (token === null || !token.length || !__pulse_s3_list_scalar(token, 4096) || token == options.continuationToken) || trunc == 'false' && token !== null) return null;
  const page = new __PulseS3ListPage(), seen = new Set<string>(); page.isTruncated = trunc == 'true'; page.nextContinuationToken = token;
  for (let i = 0; i < root.children.length; i++) {
    const node = root.children[i]; if (node.name == 'CommonPrefixes' || node.name == 'Delimiter') return null; if (node.name != 'Contents') continue;
    if (node.hasError() || !__pulse_s3_xml_spaces(node.text)) return null;
    const keyText = node.field('Key'), size = node.field('Size'), etag = node.field('ETag', false);
    if (!node.valid || keyText === null || size === null) return null;
    const key = __pulse_s3_url_decode(keyText), length = __pulse_s3_decimal(size);
    if (key === null || !key.length || !__pulse_s3_list_scalar(key, 1024) || !key.startsWith(options.prefix) || length < 0 || seen.has(key) || etag !== null && (!etag.length || !__pulse_s3_list_scalar(etag, 1024))) return null;
    const entry = new __PulseS3ListEntry(); entry.key = key; entry.byteLength = length; entry.etag = etag;
    page.entries.push(entry); seen.add(key); if (page.entries.length > options.maxKeys) return null;
  }
  return root.valid && count !== null && __pulse_s3_decimal(count) == f64(page.entries.length) ? page : null;
}

function __pulse_s3_copy_ok(text: string): bool {
  const root = __pulse_s3_xml_tree(text, 'CopyObjectResult');
  if (root === null) return false;
  for (let i = 0; i < root.children.length; i++) {
    const child = root.children[i];
    if (child.children.length || child.name == 'Error' || child.name == 'Code') return false;
  }
  const tag = root.field('ETag');
  return root.valid && tag !== null && tag.trim().length > 0;
}
