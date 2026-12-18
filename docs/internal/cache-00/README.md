# CACHE-00 · Returning text cache on Fastly Native

**Internal proposal for implementation review, 14 December 2026.** The
[baseline](baseline.json) pins `latest` before any cache changes. The
[fixture matrix](fixtures.md) separates measured controls from future gates.
This is new scope alongside [#508](https://github.com/pulse-compute/pulse/issues/508).
The [current contract](../../architecture/current-contracts.md#package-owned-host-extension-admission)
still admits only terminal transfer.

## Two distinct services

| Rule | Existing `terminal-request-backend.v1` | Proposed `cache-text.v1` |
| --- | --- | --- |
| Placement | One direct return in a plain HTTP handler or a [qualified private Router route](../host-extension-adoption/P16-router-terminal.md). Preserve the entire existing selector, including sibling restrictions. | Directly awaited call bound to a local in a plain HTTP handler or ordinary Router route. Allow sequential fetches before, between and after calls, ordinary branching, text responses and unrelated routes. |
| Inputs | Literal configured backend and empty payload. | Current handler context and typed runtime arguments. No backend binding required by cache. |
| Completion | Existing host-terminal token and HTTP authority rules. | A tagged object through the existing ready slot, ticket, settlement, result setter and resume path. The handler still chooses its response. No cache hook on response authority or result claim. |

Select by the **admitted service**, never by object result, identifier spelling
or first effect. Reject mixed services anywhere in one plan. Reject grouped
cache calls, tail returns, unawaited calls, middleware or helper placement,
forwarding, guest units and package-owned application drivers in v1.
Unrelated legal parallel fetches retain their existing rules. No scheduler
change is proposed.

## Package and call contract

Proposed package `@pulse-compute/fastly-cache`, contract `pulse.fastly-cache`,
target `fastly / native / fastly-compute-native`. The package owns its manifest,
declarations, lexical binding, diagnostics and generated ABI declarations.
Use the trusted reachable-package path and `host.extension`. No GRIP imports,
new context properties, global registration, Node implementation or implicit
JavaScript fallback. Reject cache usage on every other target.

Each row uses a fixed operation identity, current context at argument zero and
the listed ordered `package-call-argument` runtime inputs starting at index 1.
Use a static service resource `cache-text.v1` and empty static payload. Verify the
exact input names, indexes, types, local result placement and result schema.
Runtime bytes stay out of static plans and reports.

| Operation | Runtime inputs in order | Permitted result variants |
| --- | --- | --- |
| `lookup` | `key: string` | `hit {text: string}`, `miss {claim: string}`, `bypass`, `error` |
| `fill` | `key: string`, `claim: string`, `text: string`, `ttlSeconds: number` | `filled`, `bypass`, `error` |
| `cancel` | `key: string`, `claim: string` | `cancelled`, `error` |

Every result has the literal discriminator `status`. The table lists additional
fields. Success tags without fields contain only `status`. A miss always assigns
a fill obligation. Its opaque, invocation-local claim reference is bound to the
issuing lookup local, never a host handle, settlement ticket or HTTP token.
Only that local's claim may feed the matching call. Reject manufactured or
escaped claims. The provider independently checks invocation, live generation,
owner and canonical key before any mutation.

- `bypass {reason}` uses `disabled`, `stale`, `unavailable` or `too-large`.
  No fill right remains. The application can still read an authorized origin.
- `error {code, outcome}` uses a closed code set of `key`, `ttl`, `utf8`,
  `claim`, `budget`, `lookup`, `state`, `read`, `insert`, `write`, `cancel`,
  `close`. Outcome is `not-written`, `committed` (confirmed write followed
  by cleanup failure) or `unknown`. No private host details. Never blindly
  retry an uncertain operation. Driver failure, expired invocation or rejected
  settlement can prevent delivery of a result entirely.

## Fixed v1 limits

These are proposed product limits, independent of host maxima. Keep the
spike's 128-byte key and 4,096-byte value limits for the first rollout. Its
two-second lifetime is a fixture. Run [vectors.cjs](vectors.cjs) for boundaries.

| Input | Rule |
| --- | --- |
| Key | Runtime string `app:tenant:object:audience:representation:revision:schema:encoding`. Exactly eight case-sensitive, nonempty ASCII segments matching `[A-Za-z0-9._-]+`. No escaping, normalization, truncation or URL decoding. Provider prepends `pulse:ct1:` exactly once. UTF-8 wire size including prefix and separators ≤ 128 bytes. Use stable opaque IDs, never credentials. |
| Text | 0–4,096 UTF-8 bytes inclusive. Reject malformed input, lone surrogates and invalid or truncated UTF-8. Preserve bytes including BOM and embedded zero. Read up to 4,097 bytes to distinguish exact length from overflow. Require EOF and agreement with any known length. Decode once after bounded assembly. |
| Age | Required integer seconds 1–300 inclusive. No default or clamping. Widen before multiplying by 1,000,000,000 for unsigned 64-bit nanoseconds. Zero never requests purge. |
| Request | Require explicit existing `fastly.maxDurationMs` (1–30,000 ms). Pilot fixture 1,000 ms. One absolute monotonic deadline from request entry through handoff, including waits, authorization, origin and cleanup. Never restart the clock on resume. |
| Work | At most one lookup attempt and one explicit fill **or** cancellation per invocation. One live transaction and at most one body at once. At most 64 body reads including EOF or 64 writes, each checked for progress and remaining capacity. No retry loop on cleanup. |

The provider checks time before and after host calls and before settlement,
resume and response. Stop useful work on expiry, discard late values, attempt
bounded cleanup and use the existing timeout path only while HTTP authority
permits it. A synchronous transaction lookup can prevent those checks from
running. **A clock check cannot interrupt that wait.** Keep this experimental
until delayed leaders, blocked waiters and recovery are measured. If waits
cannot be bounded, do not promote transactional delivery.

## Ownership through a request

1. Start empty. Invalid inputs fail before cache I/O. A fresh, usable value
   without a fill obligation is a hit, including empty text. Close the reader
   and cache handle before delivery. Never serve stale data. A host-assigned
   insert/update obligation takes precedence over stale bytes and returns a
   miss. Without an obligation an unusable value bypasses. If state inspection
   fails, close the acquired handle and report uncertainty about cleanup.
2. Retain the obligation independently of effect tickets across an awaited
   origin fetch. Reject a second lookup, wrong key, stale claim, duplicate
   settlement or second consumption without acting on a different obligation.
   A rejected match leaves the original for invocation cleanup.
3. A matching cancellation or fill consumes the application right once, before
   dispatch. On invalid TTL/text or oversize, cancel the held transaction and
   close it before returning the error or bypass. After confirmed insert,
   ownership moves to the writer. Complete positive partial writes within the
   budget. Abandon an incomplete writer once. Only confirmed completion and
   successful closure yield `filled`. Cancel only a known outstanding right.
   After ambiguous dispatch, do not assume rollback, reinsert or double-close.
4. Detach owned resources before finalizing them. On early return, failure or
   normal `invocation.close`, abandon any incomplete writer, close any reader,
   cancel a remaining obligation, then close its cache handle. Preserve the
   primary error, record cleanup failures separately and clear invocation state.
   A trap may skip hooks. Test host reclamation and later leader progress
   independently. Never claim that a trap sent a response.

## Publication and access

Resolve current authorization, visibility and the winning revision **before**
lookup. Keep personalized data outside the cached representation. After waiting,
revalidate access and the winning revision before reuse or fill. Denial or a
changed winner discards the old bytes and relinquishes any claim. Verify the
origin status, revision, representation, length and digest against trusted
publication metadata. Apply the same integrity and current-policy requirements
on bypass. Return only an independently authorized response on cache failure.

Prepare immutable bytes, verify readback and only then advance the publication
pointer. A new revision changes the key immediately. Ignore caller-pinned old
revisions. Retire old keys by expiry, without relying on purge for correctness.
Rollback selects a verified publication under fresh policy. Application bypass
skips lookup and fill entirely. No streaming, stale serving, multiple claims,
purge API or general package lifecycle callbacks in this pass.

## Maintenance boundaries and handoff

| Boundary | Owner and next change |
| --- | --- |
| Public authoring API, lowerer trust | CACHE-02A adds the dedicated package and trusted manifest. Bind aliases by symbol and preserve authored locations. No publisher allowlist or sandbox claim. |
| Effect and capability model, provider registry | CACHE-01 extends shared admission, Fastly selection, import policy and CLI replay together. Keep the v1 contribution envelope only if exact compatibility tests pass. Preserve explicit provider resolution and unselected builds. |
| Continuation runtime, runtime target fluidity | CACHE-02B and 03 bind normal returning effects and provider-owned cleanup. Validate single delivery and original deadline. No terminal token or fallback target. |
| Configuration contract | Require the existing request budget only in cache plans. TTL is an argument. No new global defaults, schema fields or backend credentials. |
| Package publication | No manifest, export, dependency or support-tier changes here. Before distribution review the new package, exports, lockfile, packed closure, support status and docs with the release owner. |

The [spike comparison and tests](fixtures.md) are the starting point for
CACHE-01. No service, deployment, architecture approval or release is activated
by this record.
