# Bounded binary KV responses on Fastly Native

| Capability | Node JS | Fastly JS | Node Native | Fastly Native | Notes |
|---|---|---|---|---|---|
| KV `getBytes` | No | No | No | Native KV hostcalls | Bounded opaque response body, 64 KiB total per request. |

Run `node wasm/test/kv/binary-kv.cjs <installed-consumer-root>` against a working
pack. This compiles a guest and exercises the injected host. It makes no
claims about deployed performance.

```ts
const read = await ctx.kv('images').getBytes(key)
if (read.status !== 'found') return ctx.text('unavailable', {status: 503})
// Complete authorization and freshness checks before returning the body.
return ctx.response({status: 200, body: read.value, headers: [
  ['content-type', 'image/jpeg'],
  ['content-length', '' + read.value.byteLength],
  ['cache-control', 'private, no-store']
]})
```

Use raw KV objects. The effect shares versioned lookup semantics, including
the opaque generation, deadline and failure categories. It supports
`ctx.parallel`. Each successful read consumes its byte length from a cumulative
65,536-byte request budget. The first excess byte fails the read with
`too-large`. No partial response is returned. Empty objects are valid.
This is bounded buffering. Large objects still need a separate delivery path.

The response body is an opaque immutable snapshot local to the request.
Only the byte length and, when the guest includes `crypto.digestText`, the
lowercase SHA-256 digest are exposed. Check for a digest before relying on it.
Do not serialize a body, persist it, or infer authorization from it. Ordinary
KV reads still use the JSON codec. JavaScript and Node do not implement
this Fastly Native effect.
