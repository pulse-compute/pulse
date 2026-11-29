# OR-02 · Public incoming S3 upload contract

Binary upload is required for the next RC. This card fixes the interface and
settlement rules for implementation (OR-03). Installed acceptance (OR-04) and
hosted qualification (OR-08) determine the limits that release documentation
can advertise. Historical upload receipts describe research artifacts.

## Authoring

Add this method to the existing `s3` object exported by `@pulse-compute/s3`.
Export `S3PutBodyResult` from the same package. Reuse the existing literal
content-type options shape and the runtime's branded request-body type.

```ts
type S3PutBodyResult =
  | { readonly status: 'stored'; readonly byteLength: number; readonly etag?: string }
  | { readonly status: 'not-stored'; readonly reason:
        'invalid-key' | 'invalid-length' | 'too-large' | 'configuration' |
        'credentials' | 'not-authorized' | 'rejected' | 'throttled' |
        'transport' | 'timeout'; readonly httpStatus?: number }
  | { readonly status: 'unknown'; readonly reason:
        'transport' | 'timeout' | 'unavailable' | 'protocol'; readonly httpStatus?: number };

// Member of the existing facade
interface UploadMethod {
  putBody(ctx: PulseContext, binding: string, key: string, body: PulseIncomingBody,
    options?: S3PutTextOptions): PulseEffect<S3PutBodyResult>;
}
```

After authorizing this caller for the selected key, the handler may write
`const result = await s3.putBody(ctx, 'objects', key, ctx.req.body());`
and branch on `result.status`. A normal completion resumes once.
The operation ID is `s3.putBody`. Admit only a directly awaited call with the
current context, a literal logical binding, an existing S3-valid runtime key
(1–1024 UTF-8 bytes), and the inline marker from that same request. Follow
existing literal option checks. Content type defaults to
`application/octet-stream` and uses the existing 1–128 printable ASCII rule.
The API accepts opaque object bytes. Strings, byte arrays, streams, aliases,
other requests' markers, transforms, grouped/collected effects and replayed
markers are outside this form. `putText` keeps its payload-hashed text contract.

Select Node JavaScript, Node Native and Fastly Native for the RC qualification
matrix. Fastly JavaScript must refuse this operation during target admission.
Each selected target needs its own installed consumer proof. Fastly Native
also needs the deployed Compute to Fastly Object Storage proof. Scope any
origin compatibility claim to a qualified origin and signing mode.

## Binding, ownership and deadlines

- Add optional integer `maxUploadBytes` to an S3 binding. Omission disables
  upload on that binding. OR-03 accepts 1 through 33,554,432 bytes as the
  qualification ceiling. Reject invalid configuration. Release validation must
  enforce the final qualified ceiling for each target, including any reduction
  made in OR-08. `maxTextBytes` governs its existing operations.
- Require one unambiguous decimal Content-Length, including zero. Refuse
  missing, malformed, duplicate or conflicting framing (including conflicting
  Transfer-Encoding) before reading or sending. Compare safely to the configured
  cap before allocation. Meter actual bytes and require exact EOF. A valid
  declaration above the cap returns `not-stored/too-large`.
- Resolve authority from the binding (HTTPS endpoint, static backend where
  required, region, bucket and secret references). Use one SigV4 PUT with
  `UNSIGNED-PAYLOAD`. Sign the framing and selected metadata. Construct headers
  from provider-owned values and the admitted options. Fail closed if the
  provider cannot establish the selected framing. A reported ETag is opaque.
  Payload hashing, multipart uploads, redirects and automatic retries are excluded.
- Authorize using metadata or preceding effects before any body read. Reserve
  the unread input synchronously and exclusively before dispatch. Verify marker
  identity, invocation and unused state in the runtime as well as at source
  admission. Invalid/foreign/stale markers and conflicting consumers take the
  existing body-ownership error path with zero additional dispatches. Keep
  the claim out of the cloned package payload. A reserved input stays consumed
  on every exit. An unread, unclaimed input remains request cleanup's responsibility.
- One operation deadline starts before credential resolution and covers signing,
  transfer, EOF, acknowledgement and cleanup. Use the binding's existing
  finite `timeoutMs` and enclosing request deadline. Exercise 10 s operation /
  15 s request in the hosted matrix. Each invocation owns at most one upload
  and one outbound attempt. Cross-request concurrency is governed by existing
  admission. Offered concurrency 1/8/16 is a qualification dimension.
- Pump on demand with at most 16 KiB per write, observing partial writes and
  backpressure before reading the next chunk. Stop pumping on observed early
  response, cancellation or deadline. Close or abandon the claimed input,
  unfinished writer and returned response/body exactly once according to their
  ownership state. Preserve single ownership on send error and late delivery.
  On Fastly a pending request can outlive guest cleanup. Retire/reap under the
  existing lifecycle and report any unobservable host reclamation separately.

## Settlement

Dispatch becomes possible on submission to the provider send primitive,
including an error return that cannot exclude a send. Check the deadline again
after final cleanup and before publishing an outcome. Only include `httpStatus`
when a valid origin status was observed. Never expose raw rejection bodies.

| Observation | Handler outcome |
| --- | --- |
| Invalid input/configuration, unavailable credentials, local transport failure or operation timeout before possible dispatch | `not-stored` with the matching reason. An invalid Content-Length uses `invalid-length`. |
| Exact metered EOF, writer finished, complete 200 with empty body and valid bounded metadata, cleanup settled within deadline | `stored` with measured byte length and optional ETag. |
| Complete bounded 4xx other than 408, with valid framing, before operation expiry | `not-stored`. Use `not-authorized` for 401/403, `throttled` for 429 and `rejected` for other explicit rejections. A previous object may still exist. |
| Post-dispatch deadline or 408, transport loss, 5xx, or invalid protocol | `unknown` with reason `timeout`, `transport`, `unavailable` or `protocol`, respectively. Protocol includes length mismatch, early 200, redirect, malformed/truncated acknowledgement and excess metadata. A complete upload with a stalled acknowledgement expires as `unknown/timeout`. |
| Enclosing request expires or disconnects first | Existing terminal request cancellation/deadline behavior. Fence input reads, writes, late results and handler continuation. Origin state can be uncertain even if the caller never received a result. |

Admit at most 16 KiB aggregate response metadata, 1 KiB per selected metadata
value and 16 KiB rejection body. Reject ambiguous lengths, unsupported encoding
and duplicate singleton metadata. When a response cannot be validated within
bounds after possible dispatch, return `unknown/protocol` unless the deadline
or request cancellation has already won.

One PUT can replace an existing key. Callers needing safe reconciliation should
record a unique key, expected object identity and operation ID before dispatch.
After `unknown` or a lost response, inspect that exact key under the application's
authorization. Verify bytes or an independent trusted checksum when identity
matters. Matching length or an opaque ETag alone is insufficient. A single HEAD
404 can race a late commit. Keep the attempt unresolved if observations cannot
distinguish versions or writers. A subsequent upload requires fresh input and
an explicit application decision. Never automatically overwrite or delete an
ambiguous object.

## Acceptance and release gates

| Owner | Required evidence |
| --- | --- |
| OR-03 · source and lowering | Package export/type, operation and target manifests, binding validation and compiler recognition. Prove ordinary result continuation, authorization before read, rejection of aliases, prior reads, parallel and foreign/stale claims, and Fastly JS refusal. Preserve existing fetch forwarding and S3 text read/write acceptance. |
| OR-04 · installed consumer | Build from exact tarballs on all three selected targets through public source. Use loopback/injected hosts and Viceroy where applicable. Verify signature, fixed authority, runtime key encoding, zero/one byte, chunk boundary ±1, cap and cap+1, exact binary readback. At cap+1 verify zero reads and sends. Exercise short/long input, slow peers, partial writes, immediate send error, early 200/403/408/429/5xx/redirect, malformed acknowledgement, expiry during cleanup, and disconnect before/during/after transfer. Count reads, dispatches, continuation and terminal resource ownership. Run a healthy request after each fault class. |
| OR-08 · deployed public path | Run 8/16/32 MiB × offered concurrency 1/8/16 with exact readback. Repeat the upper envelope, paced and stalled clients, disconnect, early rejection and post-fault recovery. Use an instrumented origin to accept the entire body and withhold acknowledgement past the deadline. Prove one send, `unknown/timeout`, no retry/delete, independent observation of committed bytes, and healthy recovery. Record origin-observed progress separately from client submission. Record timing, guest memory, observable host usage and remaining uncertainty. Reduce advertised limits if deadline margin or provider behavior requires it. |
| OR-05/09/10 · release owners | Bind receipts to exact package/Wasm/provider identities. Include the operation in the release inventory. At qualification closure, publish enabled target/origin, signing mode, enforceable byte cap, tested concurrency and deadlines, usage example, ambiguous-result procedure and limitations in the canonical S3 package/provider references. |

Research inputs: [source and ownership](../upload-00/README.md),
[fault and cleanup findings](../upload-03/README.md),
[installed and capacity gaps](../upload-05/README.md), and
[deployed size/deadline observations](../upload-live-01/README.md).

## OR-04 installed local replay

Using the release build toolchain, run the following from the repository root
with an absolute Viceroy executable path and a fresh receipt path.

```sh
node wasm/test/s3/put-body/installed.cjs /path/to/viceroy /tmp/upload-receipt.json
```

The runner packs the release set, installs every tarball into a new external
consumer, and compares installed files with the archives before and after
execution. The consumer type-checks the public API and builds the same handler
for both Node launchers and Fastly Native. The independent loopback origin
validates SigV4, framing and object bytes, including a full PUT whose
acknowledgement is withheld. Node input streams and the Fastly ABI fixture
exercise faults that HTTP clients or Viceroy can mask. Each fault class is
followed by an independent healthy request.

The receipt records package and artifact identities, handler outcomes and
local resource observations. For Viceroy the origin remains available during
recovery, even if an earlier response stays open past the observation window.
Fixture teardown is recorded separately from provider settlement. The ABI
fixture can count guest-owned bodies and responses; reclamation of an
uncancellable host pending request is outside that observation.

The clean-machine installed S3 corpus owns the Node wire and Fastly ABI replay.
The separate `s3-upload-installed` suite task requires `PULSE_VICEROY_BIN` and
also exercises the real Viceroy transport.

The [local qualification receipt](./installed-receipt.json) records 140 outcomes
and recovery checks at source `7fe527ec799f5f4ffba0a1366514c812337124d3`.
The isolated consumer used 20 tarballs and verified 1,246 installed files.
After the origin accepted the bytes and withheld acknowledgement, each target
returned `unknown/timeout` and completed a fresh upload. Both Node targets
released the stalled origin response within two seconds. Viceroy 0.22.0 kept
one origin response open past that window for both the stalled acknowledgement
and the post-transfer client disconnect. OR-08 owns deployed settlement and
the supported size and concurrency limits.
