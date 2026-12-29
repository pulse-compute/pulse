# @pulse-compute/s3

<!-- pulse-package-status:start -->
> **Support tier:** Supported provider/extension surface<br>
> **Audience:** Applications using bounded S3 reads, writes, single-key deletion and paginated listing through Pulse effects.<br>
> **Install directly:** Yes, when an application uses S3 object operations.<br>
> **Supported entry points:** `@pulse-compute/s3`<br>
> **Stability:** The package root supports head, getText, getBody and putText on Node Native, Node JavaScript and Fastly Native. Current source adds list, delete, putBody, signUpload, copyObject and readPrefix on these three targets. Incoming uploads require maxUploadBytes. Delegated signing requires signedUploadPrefix. Installed acceptance and hosted upload limits remain RC gates. getBody returns bounded opaque binary responses with the documented HTTP subset. Fastly JavaScript is ineligible. Provider and lowering subpaths are toolchain-only; live origin acceptance is separate.<br>
> **npm:** [`@pulse-compute/s3`](https://www.npmjs.com/package/@pulse-compute/s3)<br>
> **Canonical documentation:** [Package guide](https://pulsecompute.io/v1.0.0-rc.1/packages/s3/)
>
> This release-status block is generated from the synchronized `Pulse 1.0.0-rc.1` package policy.
<!-- pulse-package-status:end -->

For direct uploads, `signUpload` delegates only a digest-bound PUT below an
explicit prefix. HEAD can read the asserted `metadata.sha256`. Use `copyObject`
with a strong source ETag and check the destination before using `readPrefix`
to inspect up to 1 MiB as hex. See the S3 guide for grant, expiry, verification
and acknowledgement requirements.

This package provides bounded `head`, `getText`, `getBody`, `putText`, `list` and
single-key `delete` effects for
Node Native, Node JavaScript and Fastly Native. Await an operation into a local
variable or use it directly in keyed `ctx.parallel`. The binding is a literal
logical name; key and text may be runtime strings. LIST accepts runtime prefix,
page size and opaque continuation token options and returns one bounded page.
DELETE distinguishes acknowledged deletion, definite rejection and unknown
outcomes. These two additions are unreleased source changes, not beta.11 npm
features; see the package guide for bounds and versioning semantics.

## Incoming binary upload

After authorizing the caller for the key, directly await the inline body marker.

```ts
const result = await s3.putBody(ctx, 'objects', key, ctx.req.body())
```

The binding selects one HTTPS origin and an explicit byte cap. A single SigV4
PUT uses `UNSIGNED-PAYLOAD`, a signed Content-Length and a signed content type
(default `application/octet-stream`). Supply one decimal Content-Length. The
provider checks the cap before reading, meters the stream through EOF and waits
for an empty 200 acknowledgement. A successful `S3PutBodyResult` carries
`status: 'stored'`, the measured byte length and an optional opaque ETag.
A definite rejection returns `not-stored`. After `unknown`, or after losing the
response, reconcile the exact key and expected object identity before deciding
whether to submit fresh input. The provider makes one attempt.

Node JavaScript, Node Native and Fastly Native implement the source operation.
Native upload applications use the existing exclusive-body execution mode. Build
structured request-body readers and other opaque input transports separately. Installed
acceptance and hosted size/concurrency qualification remain separate RC gates.
The 32 MiB configuration ceiling is the upper bound for qualification.

Providers own fixed HTTPS origin, bucket, region, named credential references,
deadline and transport. Fastly additionally requires a named static backend.
Crypto selection must include `SHA-256` and `HMAC-SHA256`. Crypto owns the
digest and MAC primitives; S3 owns signing and exact object semantics.

Put mappings under `<profile>.node.bindings.s3` or
`<profile>.fastly.bindings.s3`. A logical `objects` entry has these fields:

| Field | Value |
| --- | --- |
| `endpoint` | Fixed HTTPS origin, for example `https://objects.example.invalid` |
| `bucket`, `region` | Explicit bucket and signing region |
| `accessKeyIdSecret`, `secretAccessKeySecret` | Named provider secret references |
| `sessionTokenSecret` | Optional named session-token reference |
| `signedUploadPrefix` | Optional fixed directory for delegated PUT signing, such as `stage/`. Incompatible with session tokens. |
| `maxUploadBytes` | Optional integer from 1 to 33554432. Omission disables incoming upload. |
| `maxTextBytes` | 1–2097152; default 32768 |
| `timeoutMs` | 1–30000; default 10000 |
| `backend` | Fastly-only named static backend |

The profile declares `crypto: ['SHA-256', 'HMAC-SHA256']`. A read looks like
`const object = await s3.getText(ctx, 'objects', key)` inside a handler.

Text GET enforces the binding's `maxTextBytes` limit on raw bytes (32,768 by
default, up to 2,097,152) and strictly decodes UTF-8, preserving a BOM.
It returns the raw-byte SHA-256 digest and byte length with optional opaque ETag
and content type. HEAD requires a safe integer Content-Length but does not read a
body. A 404 returns `not-found`; other failures return a bounded reason and an
HTTP status when observed. Redirects, compression, retries and caching are disabled.

PUT accepts scalar text encoded once as UTF-8, including empty text, up to the
binding's byte limit. Use `const result = await s3.putText(ctx, 'objects', key,
text, { contentType: 'application/json' })`. Options are literal metadata; they
do not serialize text. The default content type is `text/plain; charset=utf-8`.
A complete 200 acknowledgement with an empty bounded body returns `stored`,
sent byte length, SHA-256 and optional opaque ETag. The digest identifies sent
bytes; it is not an origin durability receipt.

Add the literal `ifNoneMatch: '*'` to `putText` to sign and send a create-only
PUT to an origin that enforces the condition. A complete 412 returns
`not-stored` with reason `rejected`. After a collision or lost acknowledgement,
read back and verify the intended bytes before accepting a replay. The option
is unavailable on `putBody`.

Before dispatch, validation, credential, signing and deadline failures return
`not-stored`. A complete explicit 4xx rejection, except 408, also returns
`not-stored`. After entering send, transport loss, timeout, unavailable origin
or malformed acknowledgement returns `unknown`: bytes may already be stored.
There are no retries. Cancellation terminates the operation through the existing
request lifecycle; it does not return an S3 outcome or promise rollback. Fastly
has no pending-request cancel hostcall; invocation termination owns its release.

Node JavaScript explicitly uses Crypto's bounded Web Crypto byte realization.
Native targets compose Crypto's AssemblyScript primitives. Fastly JavaScript S3
is ineligible because its SDK projects raw headers and loses required metadata
information. This target exclusion does not gate supported targets.

Select `maxTextBytes: 2097152` per binding for 2 MiB objects; the default remains
32768. Request/schema limits are independent. Use `schemas.maxBytes: 2097152`
for a 2 MiB encoded object, and explicitly size larger transport envelopes when
JSON escaping requires it. The S3/text effect envelope is 12,648,448 bytes.
Local HTTP ingress also uses `dev.maxBodyBytes`, default 65536. Primary-memory
Native digest/S3 modules enforce a 256 MiB Wasm maximum; fixed-memory linked
guests retain their separate ABI. KV values, HMAC and JWT do not grow with S3. The acceptance
consumer uses generic JSON responses (`strict: false`) to compare the complete
result unions. Applications using strict JSON must declare response schemas.

The package root is the supported application API in the synchronized
`1.0.0-rc.1` release candidate. Provider, manifest, compiler and Native
subpaths are trusted toolchain integration, not application imports. Install
S3 with the exact compatible Pulse, CLI and provider candidate set; candidate
preparation does not imply npm publication.

See the [S3 guide](https://pulsecompute.io/v1.0.0-rc.1/packages/s3/) for the
lowering contract, support matrix and acceptance boundaries. Local acceptance
executes Node Native, Node JavaScript and compiled Fastly Native Wasm against
controlled origins. Live Object Storage evidence follows infrastructure setup.
