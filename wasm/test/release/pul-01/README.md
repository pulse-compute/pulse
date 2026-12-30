# PUL-01 · RC.2 architecture freeze proposal

**30 December 2026 · Recommend accepting the scope through #718.**
Release-owner approval remains pending. The [re-review](#post-repair-review)
covers the storage repairs that followed the original hold at #715.
Keep the API, target matrix and package boundaries fixed. Defer PUL-01G.

| Decision input | Identity |
| --- | --- |
| Re-reviewed latest through #718 | `740ff6507e8748ae9724a6f78bceb1f8bc6e2237` |
| Published RC.1 comparison | `d8fbeb2bbcc66494b7ccbbe0a13cd6bd5cec4c26` |
| Reviewed Pulse source through #713 | `af847aab6d83bbfeb052c6f7acb5799ddfbcf86a` |
| QUAL-00 working pack used for both clean consumer runs | `f0e4c355f43562961def84fe5eb34fb6fe6edc1f` |
| Independent [fastly-cache source](https://github.com/pulse-compute/fastly-cache/tree/56b9fe4f50998758ca7d517078ee3f3c6cf73606) | `56b9fe4f50998758ca7d517078ee3f3c6cf73606` |

The working pack still carries RC.1 version strings and predates #710–713.
[The receipt](baseline.json) binds the pack manifest, source catalog and built
artifacts. The later focused checks below cover changed behavior separately.
Only a new clean installation of the sealed candidate can establish RC.2 identity.

## Proposed scope

- Keep the [release catalog](../../../../release/pulse-release-manifest.json)
  authoritative. Compared with RC.1 the package set, tiers, listed entry
  points and target matrix are unchanged. Retain the updated crypto and S3
  support descriptions. The three application packages are runtime, Pulse
  and CLI. Eight supported extensions and nine implementation packages
  complete the set. The Node provider's listed `/server` export remains
  supported within an implementation package. Other internal imports gain
  no support by resolving successfully.
- Keep one authoring contract and explicit targets. Node and Fastly each
  accept Native and JavaScript subject to capability checks. Compile-only
  has no executable host. Native must prove lowering, with no fallback.
  JavaScript inspection cannot attest to dependency behavior. Host authority
  stays in explicit bindings and effects. Lowerers remain trusted build
  dependencies selected through the existing versioned contract.
- Preserve the [current contracts](../../../../docs/architecture/current-contracts.md)
  and [unreleased changes](../../../../CHANGELOG.md). The following decisions
  bound the additions and fixes under review.

| Area | Included behavior and limits |
| --- | --- |
| Fetch and identity (#650, #682, #702–705) | Schema-bound `jsonWithStatus` exposes status and a null value on unsuccessful responses. Verify explicitly selected tokens. Fastly Native refreshes issuer-bound JWKS per verification and fails closed. Keep named-secret MAC, request-owned handles and the absolute session cap. Update structural fetch mocks. |
| Provider lifecycle (#681, #687–691, #696) | Preserve the original deadline across dispatch, waits and cleanup. Settle returning operations before sending. Keep diagnostics redacted. A lost acknowledgement after dispatch cannot establish rollback. |
| Fastly metadata (#692–695, #697) | POP, region, trace, location and device hints are optional. Device flags may overlap. No hint establishes access rights. |
| KV (#699–701, #709) | Atomic expiring insert and overwrite on both Node targets and Fastly Native. Update structural mocks. TTL bounds visibility. A missing read cannot establish that ADD can reuse a key. #701 still saw conflicts around +192 s and a listing at +564 s. Keep physical reuse open. Node reference storage is process-local. |
| S3 (#706–707) | Same three targets. Literal `ifNoneMatch: '*'` supports create-only text. On conflict verify the existing bytes before reuse. Reconcile uncertain writes without automatic retry. Keep explicit upload caps and signing prefix, digest metadata, ETag-bound same-bucket copy and bounded binary prefixes. Hosted limits require separate evidence. |

### Body admission and retained values

[Structured bodies](../../../../docs/concepts/bodies.md) specify HTTP 413
for transport overflow. The [Node launcher](../../../../docs/guides/deploying-node.md)
defaults to 65,536 bytes. The fixture sets the launcher and schema ceilings
explicitly to 2,097,152 bytes. Both Node targets echo the exact UTF-8 bytes
at the ceiling, return 413 one byte over and accept a subsequent small
request. Both fixed-length and chunked sequences pass and drain cleanly.
This result covers finite buffered ingress. An S3 upload grant can select
a different JavaScript body path even on a text route. Keep that combination
outside this claim pending separate testing or explicit rejection.

Direct JavaScript execution bypasses that transport. The same program
rejects `request.body.text` with `PULSE_BODY_TOO_LARGE` and exhausts its
unhandled error path with 500. The probe checks that specific rejection.
Keep this as a characterization of the direct host. Do not promise a common
HTTP status for direct execution, or change the guest to mask a host error.

[The PUL-00 replay](../pul-00/README.md) reproduces the independent limits
on Node JavaScript, Node Native and injected Fastly Native. A 10,005,232-byte
single request is refused. Six bounded parts carry the same 5,000 dense rows
through readback, publication and recovery. S3 text overflow stops before
PUT. Fastly JavaScript rejects the requested binding combination at build time.

Under the Native fixture policy, cumulative charges cap at 64 MiB and
1,048,576 value/edge units per execution. Repeated 2 MiB reads stop on
read 16 and batches of 10,000 numbers stop on batch 35. These are workload
observations. They measure neither heap size nor RSS. Keep requests and work per
invocation bounded. The earlier downstream retention failure remains useful
diagnostic evidence. Its exact application trace and hosted performance are
outside this proof.

### Cache ownership and invalidation

Pulse owns admission, readiness, deadlines and cleanup for the experimental
Fastly Native returning path. The private external package owns its API,
lowering, claims and cache operations. Keep it outside the 20-package set.
No automatic origin fetch, purge capability or new grant is implied.

- The package bounds values to 4,096 UTF-8 bytes and TTL to 1–300 seconds.
  Key by audience, representation and revision. On change, select a new key
  and cancel obsolete claims. Refresh requires explicit opt-in and unchanged
  content proof. Expiry alone cannot revoke access.
- The handler checks authority before lookup and rechecks authority and
  revision after waiting or fetching, before delivery or fill. Withhold on
  invalid data or changed authority. Strict readers withhold on uncertain
  settlement. The opt-in origin reader may serve independently verified
  origin bytes after an uncertain fill if the final authority check passes.
  This does not establish a successful fill. Never reuse a claim or retry it.
- Optional and required waits cap at 150 and 1,000 ms with 250 ms reserved.
  Omit optional data or fail closed for a required value. A separately
  admitted required reader may bypass a timeout or skip with one bounded
  non-owning origin read under the original deadline. Keep the 4 s protected
  reader recommendation. The 2 s trial exposed expiry and refill risk.

Offline replay retains **87/92** in the first series. One owner barrier was
unconfirmed and four expected hits refilled. Three intervals exceeded TTL.
The shorter miss remains unexplained. The grouped 4 s series passed **92/92**
across IAD and LHR with 516 response checks, including revocation and
cancellation. Keep both histories. These receipts establish neither a fresh
deployment nor universal hit rate, purge timing or full host ABI coverage.

## Focused evidence

From the Pulse checkout, use Node 24.24.0, npm 11.21.3, Linux x64 and
registry access or a populated npm cache. Unpack `QUAL-00-Pulse-f0e4c355.zip`
(SHA-256 `4b0cf5d52c7e5bca6846efcbc70c35b0b46898a2b98c46da390f0e358b4c820e`).
Keep the original `consumer/package*.json` beside the sibling `pack` directory.

```sh
input=/absolute/path/to/QUAL-00
out=$(mktemp -d)
node --no-global-search-paths wasm/test/release/pul-00/run.mjs "$input/pack" > "$out/edition.json"
cmp "$out/edition.json" wasm/test/release/pul-00/baseline.json
node --no-global-search-paths wasm/test/release/pul-01/check.mjs "$input" > "$out/transport.json"
cmp "$out/transport.json" wasm/test/release/pul-01/baseline.json
```

The opt-in probe verifies the catalog, manifest, consumer files and tarballs
before `npm ci --ignore-scripts` in a temporary directory. It checks installed
integrities, tiers and all 33 named module specifiers against their owning
packages and builds both profiles. Only the driver uses direct host internals.
Two fresh runs matched byte for byte. A changed consumer lock stopped before
install and emitted no receipt. The edition replay matched its original receipt.

Other checks used a reconstructed development workspace and installed
working packages with the later source changes applied where relevant.
These are focused regressions, separate from clean-pack evidence.

| Finding | Disposition |
| --- | --- |
| #654, #686 | #681 restored Fastly JavaScript dispatch. #690 fixed the zero-effect deadline audit. The Fastly request-budget suite passed, including the error route, late dispatch fence and uncertain remote acceptance. |
| #708 | #711–712 fixed linked schema composition and narrowed negative assertions. Passed 28 linked ES256 cases and 28 status-aware JWT cases, including registered and raw key-set checks. Keep the memory audit intact. |
| KV and expiry | Runtime and conditional conformance passed, including 129 K2 target scenarios, list, delete and expiry. No deployed ordering claim. |
| #710 and #516 | The earlier 142/251 release-profile result remains partial. The recovery runner passed in 70.98 s under its 90 s limit. CLI workflow and both workspace and installed retained-report checks passed. Keep report identity diagnostics and reopen on a reproducible clean-source mismatch. |
| External package | Passed 11 contract checks against the working contracts, eight required-read checks and four FC-ABI-06 verifier tests. Recomputed the offline matrix with `node test/qualification/fc-abi-06/verify.mjs` in the independent checkout. Exact release peer installation remains separate. |

## Post-repair review

The [working-pack receipt](review.json) binds this review to the tree of
[PR #718](https://github.com/pulse-compute/pulse/pull/718). Its tested head
and the merged commit both resolve to
`f0c5def8ef5fab58a869a8bd1fe80c702f766d85`. Compared with published RC.1,
the release catalog differs only in crypto and S3 support descriptions.
Keep the cache extension independent. No release version changed.

### Focused replay

The original candidate was built on Node 24.24.0. This independent Linux
x64 replay used Node 24.19.0. It verified the archive inventory, tarball
SHA-256 and lockfile integrity, then restored all 20 packages offline.
The replay checked 1,264 package files against tarball bytes in each
consumer. The local adapters replaced npm installation with a copy of the
restored modules and the pinned dependency lock. The PUL-01 adapter used
the E/F manifest and lock digests. The package and behavior checks remained
in place. PUL-02 still requires its own clean installation.

| Check | Result |
| --- | --- |
| PUL-00 | Three 5,000-row editions on Node JavaScript, Node Native and Fastly Native. Publication, replay, retained-value boundaries and the expected Fastly JavaScript exclusion matched. |
| PUL-01 and NODE-01 | All 33 entry points resolved. Fixed and chunked HTTP input at 2 MiB, one byte over and recovery returned 200, 413 and 200 on both Node targets. The direct guest retained its separate unhandled-error result. Invalid UTF-8 and launcher lifecycle checks passed. |
| Conditional KV | All 212 clock faults terminated at 504 without a follow-up marker or late dispatch. All 110 healthy controls passed. All 72 acquired read bodies closed once. The 2,079 matrix, 162 cleanup, 81 direct dispatch and 20 boundary observations matched. |
| Metadata | At 9,999 ms oversized metadata failed with protocol error. At 10,000 and 10,001 ms the operation timed out. At 20,000 ms the request returned 504. Rejected bodies closed once without a read. |
| S3 | Passed 204 reads, 129 writes, 300 LIST and DELETE executions, 168 transfers and 138 upload cases. An additional 168 deadline probes and 36 acknowledgement and cleanup probes matched the repaired results. |

Recheck against the E/F archive identified by the SHA-256 of its
`SHA256SUMS` file. Run its offline `verify.py` before comparing reports.
The receipt hashes each observation array as UTF-8 JSON with sorted object
keys, compact separators and original row order. Compare the PUL-00 and
PUL-01 results separately from their recorded Node versions. Both sets of
application artifact hashes matched.

Seven KV fixture binaries differed only in the 128-byte UTF-16LE plan
hash. Recomputing the plan with the original and current absolute source
paths reproduced both values. Both Native upload Wasm digests matched,
but the full build reports had different digests. Retain both identities.
No artifact substitution or claim of a reproducible seal follows.
The first local S3 attempts stopped on inherited module search paths and
a missing fixture. A fresh isolated retry completed the full sequence.

### Hosted evidence boundary

The replay verified the original deployed artifact, independent provider
observations and cleanup receipts offline. It sent no new hosted requests.
Three 500s and a 503 preceded readiness. One startup response lacked the
expected Denver suffix, so the original all-traffic location check failed.
After readiness 28 requests returned 200 and three expected denials returned
403. Six stored uploads had exact readbacks. For five uncertain timeouts
the last independent reads still returned 404 after 39–64 seconds. No
rollback guarantee follows. Three LIST pages matched provider inventory.
Keep hosted capacity, deployed cross-location K4 and release qualification
open. No downstream performance decision changes Pulse scope.

### Remaining work and decision

Retain the delivered list/delete (#599), tag-byte preservation (#594),
per-call SHA scratch (#655) and explicit HS256 `verifyMacText` for independent
proofs (#601). The chooser now points to release support and both fetch guides
refer to the canonical method rules (#602). Defer further SHA optimization,
MCP root guidance (#653), phase timeouts (#577), rate limiting (#566),
the open forwarder experiment
(#656) and observability expansion. Older trackers #508 and #572 convey no
release approvals. Application policy, purge timing and rollout stay with
their owners. No downstream sign-off is required.

1. **Focused re-review complete.** Retain the original #715 hold and
   pre-fix failures. The [post-repair evidence](review.json) supersedes
   the request to repeat these probes on a single working pack. Recheck
   affected behavior if the reviewed source changes.
2. **Release-owner decision pending.** Record accept or hold on the PR with
   owner, date, reviewed source and evidence commit, review link and any
   conditions. Merging the evidence alone does not accept the freeze.
3. **PUL-02 remains gated.** After acceptance and owner direction, prepare
   from main against reviewed latest. Bind the PR head, base, candidate tree
   and sealed pack. Use reviewed candidate pins for fresh consumer replays.
   Complete the full release profile, installed feature and hosted upload
   checks, Fastly reality, local K4 and deployed Pulse cross-location K4.
   Report seal and feature results separately. Preserve failed attempts.
   The [release instructions](../../../../release/AGENTS.md) cover only the
   specified local Viceroy 0.21.0/0.21.1 missing-key discrepancy. Retain its
   raw failure and explicit disposition. Do not extend it to multi-winner
   results, later versions or deployed K4. The beta.6 exception expired.
4. **PUL-03 remains owner-controlled.** Review terminal results and freshness
   before merge, provenance binding, tag, publication and registry verification.
