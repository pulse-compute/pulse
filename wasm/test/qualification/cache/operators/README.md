# CACHE-05A · Operating the external transaction fixture

**Experimental, synthetic data only.** The [hosted pilot](../hosted/README.md)
remains a no-go for PX. A synchronous lookup can outlast the deadline.
The later fetch timeout fix does not bound this call. This example adds an
operator-controlled path to a separate test application. Neither the
CACHE-04A binaries nor the published Pulse API acquire a cache.

## Run and inspect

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

## Counters and redaction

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
