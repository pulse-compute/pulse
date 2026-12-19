# Operating the external transaction fixture

**Experimental, synthetic data only.** The [hosted pilot](../hosted/README.md)
remains a no-go for PX. Both examples keep cache behavior in private test
packages. The synchronous CACHE-05A lookup can outlast the deadline.
BOUND-04A bounds readiness only. Acquisition, body I/O and cleanup can
still block. Neither example changes the CACHE-04A binaries or public API.

## BOUND-04A · Direct outcomes

Run `node wasm/test/provider/assert-fastly-bounded-operators.cjs` from the
repository root. The `fastly-lifecycle` suite includes the same checks.
Set `PULSE_VICEROY_BIN` to Viceroy 0.22.0 for the [HTTP replay](bounded-local.cjs).
Both paths use synthetic data and require no account. The script type-checks
and compiles [bounded.ts](bounded.ts) and [prepared.ts](prepared.ts) and
prints their individual Wasm hashes.

The [observed package build](../../../fixtures/returning-cache-bounded/observed.cjs)
extends the [bounded fixture](../../../fixtures/returning-cache-bounded/README.md)
with closed result fields. Use strict Fastly Native, info reporting, the
`origin` and `cache-ops` bindings below, and a 2,000 ms request deadline.
The observed lookup, fill and cancel set has its own reviewed grant
`43dc00a5f706cae8cf61d0e438517d7130beb1541fb6979695ca449bf4181ecd`.
The 150 ms readiness cap and 250 ms continuation reserve are test inputs.
Time spent authorizing consumes the original request budget.

Pass complete endpoint writes to `waitCounters().observe(message)` in
[counters.cjs](counters.cjs). Use one collector per window. It accepts only
exact records such as `[pulse:info] cache.wait.v1 timeout\n` and stores nine
saturating unsigned 32-bit counts. Partial, combined, unknown and legacy
records are ignored. The handler emits at most three fixed records.

| Counter | Meaning |
| --- | --- |
| `ready` | Readiness signalled. Acquisition, integrity checks or a write can still fail. |
| `timeout` | The helper reached the soft cutoff and the caller relinquished its pending wait. |
| `skipped` | No wait allowance remained. Dispatch can skip even starting the operation. |
| `failed` | Lookup could not start or the readiness call failed. |
| `cleanup-failed` | The invocation's sticky cleanup bit was set on a returned operation. Preserve the original wait outcome. |
| `omitted` | Application chose 200 without the optional value. |
| `unavailable` | Application chose 503, including rejected fallback admission. |
| `fallback` | Application chose a verified 200 from the alternate path. |
| `bypass` | Trusted policy routed around cache before lookup. |

Count one wait outcome per delivered lookup. Count cleanup and response
decisions separately. A failed close can yield both `timeout` and
`cleanup-failed`, followed by `unavailable`. A 300 ms post-ready stall
still counts as `ready`. Never add CACHE-05A's elapsed `wait` to these
totals. Handler events describe decisions, and client receipts establish
delivery. Hard expiry, a trap or final disposal can occur outside observable
handler code. Check the cleanup export after settlement where available.

Only the application can decide that a value is optional. On `timeout` or
`skipped`, trusted policy may select `x-wait-policy: optional` for a public
omission. Required, missing and unknown policies fail closed. No waiter
gets a claim or takes the miss path. Operation errors fail closed even
when the value is optional.

The separate `fallback` policy exercises one request to a private endpoint
with one active content read at the synthetic origin. A concurrent request
gets 503 before reading. Check the complete bytes, reauthorize and confirm
the winner, enabled mode and fallback permission before returning content.
Never retry or publish that result. The local slot provides no distributed
admission guarantee. Keep fallback disabled for the BOUND-05 contention runs.

The injected host checks raw writes, collected messages and counters with
canaries for keys, handles, claims, credentials, payloads and private URLs.
Endpoint failure, failed writes, short writes and zero-byte writes must
preserve host operation order, status, headers, body and a single send.
Keep raw traces private. Missing telemetry cannot establish success.

## CACHE-05A · Synchronous control

From the repository root with workspace dependencies installed, run
`node wasm/test/provider/assert-fastly-returning-operators.cjs`. It compiles
[app.ts](app.ts) against the private package, exercises the generated Wasm
with injected host calls and checks the QA driver's output with synthetic
fetches. Setting `PULSE_VICEROY_BIN` to Viceroy 0.22.0 also runs the
[local HTTP scenario](local.cjs) and counts actual named endpoint writes.
No account or token is needed. The injected cases also run in
`fastly-lifecycle`.

The example uses strict compilation, `pulse.reporting` set to `info`,
Fastly Native, `fastly.maxDurationMs` of 1000, and these bindings.

| Binding | Reviewed example value |
| --- | --- |
| backends | Map `https://origin.test` to the trusted `origin` backend |
| logEndpoint | `cache-ops` |
| returningSha256 | `d9166014355131a01f010d8872df9695e69706276d13ad4a269b24fe99e5a9ae` for this lookup, fill and cancel set only |

## Publish, read and revoke

1. Prepare immutable bytes for one tenant, resource, audience, representation,
   revision, schema and encoding. Include an application namespace. For example,
   `px:tenantA:item7:staff:html:r2:v1:utf8` has eight fields. Write the object
   first. Read it back and verify length, digest and ownership before atomically
   moving the authorized pointer from r1 to r2. On failure leave r1 current.
2. Require fresh, uncached, authenticated policy replies on both `/current`
   and `/verify`. Set private, no-store policy at the origin and exclude
   these paths from intermediary caching. Only the policy service can set
   `x-winner` and `x-cache-mode`. Never derive scope, winner or mode from
   client headers. Keep the content backend private. The example passes the
   access credential only to policy and rejects missing winners.
3. The synthetic origin defines the entire expected UTF-8 text as
   `edition·<winner>·✓`. Compare all of it on hits and require both HTTP 200
   and identical text on origin reads, including bypass. For real data use a
   verified manifest binding exact bytes and length to the authorized winner.
   The test string is only a fixture. Do not accept an origin's self-reported
   digest as verification.
4. Reauthorize and compare the winner after lookup or origin I/O, before
   serving or filling. A revoked reader gets 403. On a changed pointer or
   withdrawal of cache permission the cached path returns 409. Cancel a held
   claim on rejection. Return private, no-store responses on success.
   Never use TTL or purge completion to grant access. A final check cannot
   make the subsequent write atomic with revocation. Every later read checks
   current policy again.

## Bypass and rollback

- For an emergency, disable fallback at the origin and set policy to bypass.
  Check origin capacity before shifting traffic. If safe direct reads are
  unavailable, deny access. Do not serve an unchecked winner.
- Set the trusted policy response to `x-cache-mode: off` on both checks.
  Only exact `enabled` opts in. Missing and unknown values also bypass.
  Confirm a previously warm request reads `/value` and rechecks policy,
  with zero new lookup, insert or cancel calls. Check denied requests too.
  Bypass cannot interrupt a blocked invocation or undo an in-flight write.
- On suspect bytes, unauthorized delivery, stuck waits or uncertain cleanup,
  keep bypass on. Withdraw the affected winner. Restore the last verified
  authorized immutable revision only if it still passes current policy.
  Otherwise deny. Never reuse a revision for different bytes.
- For binary rollback, restore the previously verified prepared-only build
  with its matching configuration. Verify its artifact hash, absent cache
  imports, origin receipts, byte equality and denied access before admitting
  traffic. Removing a grant alone makes the extension build fail. Do not retry
  an uncertain mutation. Require fresh qualification before re-enabling.
- [prepared.ts](prepared.ts) is the executable rollback control. Build it
  with the trusted backend alone, without the returning grant or log binding.
  Verify the selected extension list is empty and the Wasm has no
  `fastly_cache` or `fastly_log` imports. Exercise it even while policy says
  enabled. The replay checks a direct read, fresh authorization and denial.
  Preserve independently reviewed artifact digests for real rollbacks.

## CACHE-05A counters and redaction

Feed each complete named-stream message to `counters().observe(message)` on
one [collector](counters.cjs) per reporting window, then read `snapshot()`.
The collector accepts exact records such as `[pulse:info] cache.v1 hit\n`,
ignores malformed or partial records and retains eight saturating unsigned
32-bit counters. The example writes at most five fixed records per request.
No request-derived labels, raw errors, keys, claims, payloads, credentials
or URLs enter the messages.

| Event | What increments it |
| --- | --- |
| hit | Cached text passed integrity and fresh authorization |
| miss | A transaction claim was granted |
| wait | A completed lookup took at least 50 ms between successful wall-clock samples |
| fill | The package confirmed a completed write |
| bypass | Policy skipped cache or the package returned bypass |
| error | A reported operation failure or rejected content |
| cleanup | An explicit cancellation returned |
| cleanup-error | That cancellation reported failure |

A request can contribute to several counters. Wait is a latency signal.
It includes body work and clock movement and cannot prove queueing. A blocked
or timed-out call may never reach the second sample. Compare with independent
client elapsed time, status counts and origin receipts. Log delivery is
best effort. Do not infer success from silence. The injected host separately
checks `pulse_fastly_returning_cleanup_failed()` after settlement, including
a timeout where disposal fails. Automatic disposal and traps are outside the
handler's cancellation counters. Traps can skip cleanup entirely.

The [QA driver](../hosted/driver.js) emits a validated single POP or null
and fixed response classifications. For unexpected synthetic bodies it
retains lengths, shape and SHA-256. Even hashes can identify guessable data.
Keep this driver synthetic. Never export raw host traces or request objects.

## Compatibility and package authorship

| Surface | Boundary |
| --- | --- |
| Fastly Native | One returning owner in a plain HTTP handler or ordinary Router route. Bind each awaited call to a local. |
| Synchronous CACHE-05A | Original grant and `cache.v1` elapsed signal. No readiness deadline. |
| Bounded BOUND-03 | Opt-in `bounded-wait.v1`. Requires async lookup, select, consuming wait and pending close. Existing examples and grants are unchanged. |
| Observed BOUND-04A | Separate grant and `cache.wait.v1` records. Keep wait and cleanup fields in the external package. |
| Prepared only | Backend reads and policy checks. No cache authority or telemetry dependency. |
| Terminal backend / GRIP | Separate plan. No handoff or response authority in a returning operation. |
| Parallel groups, streaming, multiple claims | Unsupported by this fixture. One lookup per fresh invocation. |
| JavaScript, Node, browser | No executable binding from this fixture. No implicit fallback. |
| Viceroy / injected host | Local behavior and fault evidence only. Hosted multi-POP readiness remains open. |

Start from the [external fixture](../../../fixtures/returning-cache/README.md)
and [lowerer contract](../../../../../docs/contributing/package-lowerer-contract.md#host-extension-contribution-v1).

1. Own the npm facade, types, package contract and lowerer in the external
   package. Declare provider-dependent Native lowering and explicit unsupported
   targets. Resolve imports lexically and emit only reachable operations.
   Keep provider SDKs and cache semantics out of the Pulse handler context.
2. Declare ordered scalar inputs, closed status variants and exact ABI
   signatures. Bind runtime and dispose code through `returning.v1`. Review
   the trusted dependency, runtime bytes and imports. Compute the grant with
   `hostExtensions.returning.grant` over the reviewed selected contributions
   and pin it independently. Re-review changes. Never auto-approve a new hash
   during deployment.
3. In this fixture use eight nonempty colon-separated ASCII fields containing
   letters, digits, dot, underscore or hyphen. Allow 118 bytes plus the
   ten-byte prefix, at most 4096 UTF-8 body bytes and 64 I/O iterations per
   read or write. TTL is an integer from 1 to 300 seconds, here 2 seconds.
4. Keep handles private. Pass the original miss claim and unchanged key to
   exactly one fill or cancel. Consume the right before dispatch. Close or
   abandon resources once, dispose any outstanding claim on normal close and
   report cleanup failure independently. Distinguish not-written, committed
   and unknown outcomes. Test wrong owners, late delivery, partial I/O,
   traps, uncertain writes and unused-package imports before qualification.
5. For bounded lookup, declare the cap and reserve on the operation. Capture
   the helper result before acquiring or closing. Handle the pre-dispatch
   skip separately. Drop only the pending handle on abandonment. After
   transfer never close it again. Expose a closed outcome and a cleanup
   flag to the handler. Keep policy and fixed log messages in the application.
