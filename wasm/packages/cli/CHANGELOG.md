# Changelog

Pulse follows semantic versioning for public releases. The repository begins its public history with the `1.0.0-beta.1` prerelease.

## Unreleased

- Fix Native builds that verify ES256 or RS256 tokens in an application whose
  registered schemas use optional, `ScalarRecord` or `JsonValue` fields. They
  failed with `PULSE_GUEST_UNIT_MEMORY_MISMATCH` on Node and Fastly.

- Add digest-bound S3 upload signing, SHA-256 metadata on HEAD, same-bucket
  copy with a required source ETag and exact binary prefix reads on Node
  Native, Node JavaScript and Fastly Native. Delegation requires an explicit
  signing prefix on the binding.

- Support signed create-only `s3.putText` with literal `ifNoneMatch: '*'` on
  Node Native, Node JavaScript and Fastly Native. Preserve the existing
  rejection and uncertain-write outcomes without automatic retries.

- Add request-time `crypto.randomHandle(ctx)` and exact-text
  `crypto.signMacText` with a named secret. An optional absolute deadline
  on `jwt.sign` caps issuance at the earlier of the session deadline and
  the configured lifetime.

- Allow `jwt.verify(ctx, reply.value.id_token, ...)` after a schema-bound
  `jsonWithStatus` fetch. Handlers can reject unsuccessful token responses
  before verification. Fastly Native also applies registered schemas to
  refreshed key sets and implements `typeof` for claim checks.

- Fastly Native can verify RS256 tokens against a fresh JWKS from a fixed
  HTTPS endpoint. Pin the issuer in the verification policy and pass
  `keys: doc.keys` from the immediately preceding JSON fetch. Every verification
  requests a new set and fails closed if refresh or key selection fails.

- Allow `jwt.verify(ctx, exchange.id_token, { ... })` with a direct JSON field
  from a preceding `const exchange = await ctx.fetch(...).json()`. The compact
  token uses the existing static verification policy on Node and Fastly.
  Request bearer extraction remains explicit through `jwt.bearer(ctx.req)`.

- Add atomic `insertIfAbsent(key, value, { ttl })` and
  `putExpiring(key, value, { ttl })` on Node Native, Node JavaScript and Fastly Native.
  TTL is in whole seconds. Existing two-argument writes keep their results.
  Structural mocks of `PulseKvNamespace` need the new method and overload.
  Fastly Native passes the duration and write mode in a single KV insert.
  Hosted reclamation can lag expiry. Fastly JavaScript remains unsupported.

- Add `ctx.fetch(url).jsonWithStatus<T>('app.User')` for a single request
  with a required registered schema. Successful HTTP responses carry the
  validated value. Other statuses carry null without reading the body.
  Structural mocks of `PulseFetchOperation` need the new method.
- Expose optional execution POP, region, sandbox trace ID, client country
  and subdivision, and device hints to Fastly Compute HTTP handlers and
  middleware. The execution region describes the POP. Client geography
  describes the connecting peer. Mobile and tablet hints can both be true.
  Portable contexts and test doubles can omit `fastly`. Direct reads such
  as `ctx.fastly?.pop` select the corresponding Fastly capability.
- Restore Fastly JavaScript dispatch on hosts without a built-in
  `AbortController`. Fix Fastly Native deadline import checks on synchronous
  error routes and add opt-in request timeout diagnostics. A timeout after
  dispatch leaves the outcome of a remote write unknown.
- Add experimental Fastly Native support for trusted host extensions that
  return a result to the handler. Execution requires an explicit request
  deadline and a SHA-256 pin for the reviewed contribution set. An operation
  can opt into a bounded wait within that deadline. The cache fixtures remain
  qualification examples outside the published package set.
- Support eligible returning operations through composed Fastly Native
  routes and clean up outstanding operations before sending the response.
  A dedicated S3 `getText` binding can opt into an experimental `readBudget`
  for one guarded read after a bounded wait. The original request deadline
  remains in force.
- Preserve the `verifyMacText` and `getVersioned` effect names in Node
  diagnostics. Use per-call scratch space for Native one-shot SHA-256.
- Redact original inputs in CLI and Wasm guest-link diagnostics without
  rescanning replacement markers.
- Fix log and error redaction so a shorter registered secret can no longer split
  a longer one and expose its remainder, and inserted `<redacted>` markers are
  never rewritten. Redaction now makes one longest-first pass in the JavaScript
  runtime, Fastly Native and the retained Entities adapter. Conditional KV text
  now redacts as complete strings or quoted JSON tokens on both targets instead
  of substrings, so short keys, field names and values no longer mask ordinary
  words; Secret Store values keep substring redaction.

## 1.0.0-rc.1 — Release Candidate (2026-11-26)

- Add public incoming binary uploads through `s3.putBody` on Node JavaScript,
  Node Native and Fastly Native. Each upload requires a binding byte cap.
  A missing acknowledgement after dispatch leaves the write outcome unknown.
- Repair Fastly Native host handle ownership and add resource-lifetime checks.
- Add bounded secret-backed HMAC text verification and repair Native guest
  composition for JWT with HMAC, digest, S3 and independently registered schemas.
- Close Fastly host-backed asset bodies after reads and preserve Native asset
  bytes through the public Node launcher, including GET/HEAD handling.
- Add bounded S3 listing and single-key deletion, and avoid repeated unused
  project-import admission scans within one compiler resolver.
- Recheck conditional KV deadlines on rejected provider completions, including
  overdue timers. Preserve write uncertainty and add contention, cancellation,
  request/member deadline, and terminal qualification evidence regressions.
- Fix public handler result declarations for supported Assets, S3 opaque-body,
  and GRIP responses. Add strict installed-consumer coverage without widening
  Native source admission or changing response ownership.
- Align canonical host fetch admission with the JavaScript runtime: reject invalid
  methods and malformed headers before dispatch, and preserve an explicit empty
  JSON content type. Add installed-runtime DELETE/OPTIONS HTTP regressions.
- Preserve exact historical manifest bytes during release-tag validation and
  direct issue reporters to documentation for their installed release.

## 1.0.0-beta.11 — Beta (2026-11-01)

- Add opt-in per-fetch collected outcomes and transport timing across supported
  execution paths. Preserve existing deadline lifetimes and opaque-body behavior;
  new provider phase timeout policies remain deferred.
- Add the versioned package host-extension contract with bounded Fastly Native
  terminal handoff. Qualify GRIP WebSocket passthrough and Fanout plus an
  independently named package through the same admission and lifecycle path.
- Add schema-bound event result payloads and successful sequential Native event
  instance reuse, preserving disposal after failure, cancellation or traps.
- Expose installed JSON/HTML report comparison and improve source/freshness
  diagnostics, package attribution, MCP guidance and cold-start instructions.
- Fix outbound tuple headers and method declarations, forwarding composition,
  late cancellation and disposal rejection handling. Retain bounded fetch
  measurements without claiming a general CPU overhead or allocation guarantee.

## 1.0.0-beta.10 — Beta (2026-10-21)

- Add bounded dynamic effect collections and `ctx.call` for shared authored
  computations across Router and MCP applications on Native and JavaScript.
  Effect scheduling, cancellation and deadlines remain explicit and bounded.
- Add portable immutable binary resources with build/report attribution, and
  the compiled Pulse context MCP application with deterministic sparse lexical
  search, documentation reads, examples and diagnostic guidance.
- Extend Fastly Native with opt-in dynamic backends, bounded KV list/delete and
  named production log streams. Correct transport error detail layout and retain
  bounded diagnostics and explicit provider capability admission.
- Fix Node doctor admission, schema wrapper error boundaries and route-scoped
  report bindings. Add installed offline `pulse docs` and command-aware evidence
  status reporting.
- Use bounded O3/shrink2 optimization for ordinary Native builds, with explicit
  `--native-shrink0` and experimental convergence opt-ins. Fix linear UTF-16
  string assembly under shrink2 and document workload-specific measurements.
- Move hosted documentation delivery to the website repository. Release
  qualification retains source-only documentation evidence; release preparation
  preserves tagged product metadata without rebuilding historical HTML.
- Refresh canonical optimization guidance, executable example measurements and
  the MCP workflow. Bound release CI concurrency and compiler memory while
  preserving exact-candidate recovery, complete coverage and cleanup checks.

The release owner accepted the outstanding deployed dynamic-backend, KV and
logging evidence gaps for beta.10, including deployed Pulse cross-location K4.
These dispositions preserve raw failed/not-run results and do not establish
semantic passes. Required local and installed acceptance, final qualification,
publication and separate website promotion remain outstanding; see the
[beta.10 readiness ledger](https://github.com/pulse-compute/pulse/blob/a9e49e1e71c3772ed62f272ab3c1f4b160731ff5/docs/internal/beta10/README.md).

## 1.0.0-beta.9 — Beta (2026-10-15)

- Expand Native reports with authored handlers, source-bound analytics,
  contextual helper and resource associations, and explicit identity coverage
  in comparisons. Retained evidence continues to distinguish proven facts from
  unavailable attribution and does not imply exclusive byte ownership.
- Add the full-window Execution Explorer and binding views to offline HTML
  reports, compact relationship facts, and raise default report budgets for
  larger applications.
- Reduce scalar and handle retention on eligible Native paths with bounded
  numeric regions and compiler-proven lifetime checks. Preserve loop budgets,
  effect boundaries, and conservative exclusions; measurements remain specific
  to their recorded workloads and providers.
- Support bounded Fastly Native forwarding and retain paired Rust/Pulse
  forwarding and memory evidence without turning fixture results into general
  performance guarantees.
- Resolve bounded npm source exports for Native and admit trusted external
  package lowering contracts, including declared Wasm runtime bindings on Node.
  Contracts and provider capabilities remain validated; package lowerers execute
  as trusted build dependencies, without a sandbox guarantee.
- Increase bounded HMAC signing input support to 64 KiB.
- Fix Fastly Native logging through stdout and preserve HTTP error boundaries
  in applications that also declare event entries.
- Add checkout-bound development task recovery, balance Native CI shards, and
  reuse validated documentation builds. Harden release-worker cleanup, orphan
  recovery, process-instance locks, and environment-change diagnostics while
  retaining exact-input and complete-coverage requirements.

Conditional KV/CAS still requires dedicated evidence or an explicit disposition
for the final beta.9 candidate. The known local Viceroy discrepancy retains its
raw failure and existing non-blocking disposition; deployed Pulse cross-location
acceptance remains separate. This preparation does not claim a release seal,
publication, deployment, or validation of downstream applications.

## 1.0.0-beta.8 — Beta (2026-10-12)

- Expand Native reports with entry and implementation identities, helper and
  middleware consumer links, scoped resource and schema inventory, static
  response payload observations, and containing-body views. Shared associations
  remain nonadditive; missing evidence remains unavailable.
- Add an internal report comparison contract, canonical JSON and offline HTML
  renderer with compatible-evidence checks, explicit additions/removals, and
  artifact provenance. Public CLI/MCP comparison adapters remain separate work.
- Improve report navigation and compact route views; retain build-stage timings,
  effective compiler settings, optimization flags and toolchain identities.
- Add reproducible manual performance baselines and comparisons, including
  Pulse/Rust and shared-ABI memory investigations. Measurements remain scoped to
  their fixtures and environments; they are not universal performance claims.
- Add the opt-in Native `--elide-json-cache-arena` build/compile flag. It omits the
  json-as arena when string caching is disabled, preserves enabled caches, and
  can increase peak memory for allocation-heavy workloads. Defaults are unchanged.
- Correct absent versus empty Fastly request and fetched-response headers.
  Recover fetch transport failures through application error handling, and enforce
  bounded fetch header deadlines with explicit timeout/error responses and cleanup.
- Preserve safe structured logging metadata during KV redaction while retaining
  known-secret and KV-value protection.
- Qualify release PRs before merge into main and let npm/docs publication consume
  their verified package and documentation artifacts. Publication no longer repeats
  build, pack and seal after main; exact source/artifact binding remains required.
- Front-load cheap release checks and Fastly prerequisites, correct compiler
  admission hints, and explain verified checkpoint reuse and rerun reasons.
  Required coverage, deadlines and same-candidate recovery safeguards remain intact.
- Consolidate documentation procedures, preserve the exact-tag beta.7 documentation
  snapshot, and refresh measured Fastly example sizes after the correctness fixes.

Exact per-route ownership and complete reachability remain limited; containing
bodies are not isolated handler sizes. Deeper attribution proofs and source-map
integration are deferred. Scalar-retention optimization and additional provider
capabilities remain follow-up work.

Conditional KV/CAS requires dedicated beta.8 evidence or an explicit disposition
for the final candidate. The beta.6 exception does not carry forward; raw failed
or not-run results remain visible. This preparation does not claim a release seal,
registry publication, hosted deployment, or final-candidate tick acceptance.

## 1.0.0-beta.7 — Beta (2026-10-07)

- Add `pulse report` for completed Native build evidence: terminal summaries,
  deterministic JSON capsules and offline HTML views of routes, schemas and
  physical Wasm sizes. Historical replay uses retained evidence without running
  project handlers, rebuilding or contacting providers.
- Keep Report's attribution gaps explicit: incomplete reachability/resource
  provenance is labeled, Own/Shared ownership remains unavailable, and byte
  totals do not imply exclusive ownership or removal savings. Richer compiler
  telemetry is deferred to beta.8; full browser qualification remains partial.
- Retain literal Native error-boundary bindings through private wrappers while
  preserving dynamic shared-stage/helper boundaries and error transfer behavior.
  This improvement applies without an experimental size flag.
- Share exact package construction across release consumers, consolidate repeated
  JWT and installed-corpus checks, and bound candidate work with terminal evidence
  and supervised cleanup.
- Recover verified same-candidate work and add bounded isolated seal workers with
  separate compiler admission and memory budgets. Keep checkpoint qualification
  manual and preserve failed attempts and exact source/artifact identities.
- Retire frozen O-10/O-11 optimization qualification replays while retaining their
  current regression owners and recoverable historical observations.
- Add a small manual Node performance baseline and guarded comparisons. Split
  final Native emission into private owners without changing measured artifact
  bytes; the cleanup establishes no compiler speed or Wasm-size improvement.
- Add `@pulse-compute/mcp` to the synchronized release package set as a supported
  host extension with root and `/node` imports and no runtime dependencies.
- Qualify modern MCP HTTP with the official client and Claude Code, and provide
  explicit stateless compatibility for the measured Codex client.
- Replace the proxy example with a bundled, read-only Pulse context application:
  starter plans, search, cited contracts, maintained examples and diagnostic help.
  Its standalone Node host runs the built app without workspace execution access.
- Give the installed context journey one mandatory release owner, retain the
  bounded authorization checks, and complete the inert MCP name bootstrap and
  owner-confirmed publisher setup. Final tagged qualification and actual OIDC
  publication remain separate release steps.
- Qualify and audit one publication candidate before protected approval, reuse
  its accepted package bytes, require the Fastly lifecycle and bound isolated
  worker/compiler admission. Verify the published context app after registry
  checks and retain its terminal report, including failures.
- Purge the documentation CDN after promotion and before public verification;
  preserve the beta.6 documentation snapshot from its exact release tag.

Conditional KV remains a separate release qualification. Beta.6's accepted local
Viceroy CAS failures and deployed cross-location deferral apply only to that
candidate. Beta.7 requires its own qualification or explicit owner disposition;
raw failed/not-run results remain unresolved, and public CAS semantics are unchanged.

## 1.0.0-beta.6 — Beta (2026-10-04)

- Combine bounded Node request forwarding, experimental finite generated output
  and UTF-8 transforms with the current helper/shared-stage Native compiler work.
  Size modes remain opt-in; no default optimization or target fallback changes.
- Add bounded opaque S3 `getBody` responses on Node Native/JavaScript and Fastly
  Native, and embedded Assets bytes through the existing qualified interfaces.
  Fastly JavaScript S3 remains ineligible; arbitrary binary inspection is excluded.
- Qualify the explicit Node `/server` export for finite production HTTP, including
  build identity, overload, readiness and graceful draining. Streaming/output/
  transform/S3-body/blob-specific launcher qualification remains separate.
- Tighten Entities integration, JWT signing/verification and cleanup, and the
  private MCP adapter. MCP remains unpublished and outside the 19-package set;
  Native signature-guest composition restrictions remain enforced.
- Require the separately selected installed-feature proofs and preserve exact
  package/artifact identity. Fix guest JSON roundtrips while retaining ordered
  arrays and exact trust values; beta.5 historical guest-cache evidence remains
  distinct from current candidate cache reuse.
- Refresh example Wasm sizes from rebuilt default and experimental-size artifacts,
  clarify bounded support limits, and preserve the reviewed npm `latest` tag.
- Retain the documented Viceroy missing-key CAS discrepancy as non-blocking by
  release-owner direction. Raw failures remain recorded, CAS semantics are
  unchanged, and deployed Pulse cross-location acceptance remains separate.

## 1.0.0-beta.5 — Beta (2026-09-16)

- Add bounded application-owned JSON decoding, pure application loops and string
  trimming, execution-owned wall time, and exact-text SHA-256 digests.
- Preserve schema/KV parity, optional-property absence, JWT JavaScript support,
  application error handling, bounded UTF-8 input and HTTP outcomes across the
  selected targets.
- Add provider-owned HTTP request deadlines and verify their exact packed
  consumer closure, including cumulative effects and uncertain write outcomes.
- Preserve source-qualified effect identity and multifile composition through
  exact installed packages.
- Bound Fastly Native string concatenation and avoid eager collection allocation
  for scalar values, resolving large schema-encoding memory traps.
- Preserve bounded Fastly Native request headers and raise selected digest/S3
  text capacity to 2 MiB.
- Share npm registry visibility polling across all release packages.
- Add a release-owner tagging helper with a dry-run default, clean-source and
  remote-main checks, and immutable existing-tag handling.

## 1.0.0-beta.4 — Beta (2026-09-14)

- Add `ctx.encodeJson(value, 'schema.id')` for schema-validated, bounded JSON text
  before storage or other effects, across JavaScript and Native execution.
- Add manual release preparation that opens a draft PR, validates version
  readiness before main, and leaves final tagged-source sealing to publication.
- Preserve published documentation and changelog history while advancing
  current references during release preparation.

## 1.0.0-beta.3 — Beta (2026-09-14)

- Fix CLI storage execution on Node Native, Node JavaScript and the Fastly Native local fixture host, including S3 response streams, bindings and conditional KV.
- Keep the last working Native application available when a development reload fails.
- Allow bounded npm registry propagation time and publish future releases directly under the `latest` npm tag while retaining the Beta release label.

## 1.0.0-beta.2 — Beta (2026-09-13)

This candidate synchronizes the 19-package release catalog and prepares the
next npm `beta` release:

- adds bounded S3-compatible object storage in `@pulse-compute/s3`, backed by
  the Crypto hashing and signing primitives; the Assets contract stays intact;
- adds conditional KV operations and opaque generation tokens, with explicit
  conflict handling and no non-atomic emulation;
- propagates explicit JavaScript targets through project analysis, retaining
  resolved static third-party imports and ordinary awaited calls while
  checking Native eligibility independently;
- clarifies maintainer ownership, target boundaries, evidence requirements,
  and human release authority;
- links public and internal package listings to npm and preserves the exact
  published beta.1 documentation snapshot alongside the beta.2 documentation.

Conditional KV acceptance remains gated separately from the aggregate seal:
Viceroy 0.21.0 creates a missing key for an existing-generation CAS, contrary to
the required conflict behavior, and deployed Pulse cross-location acceptance
is still pending. The standalone live Fastly probe confirms missing-key
rejection but does not satisfy those Pulse acceptance gates. See
[`wasm/test/kv/K4.md`](https://github.com/pulse-compute/pulse/blob/16444cc5e116498e1fdf5f1e4815b4b8c3c74349/wasm/test/kv/K4.md) for the evidence and release boundary.

## 1.0.0-beta.1 — Beta (2026-08-01)

The first public Beta establishes a native-first Pulse application contract
and completes the synchronized release candidate:

- promotes `@pulse-compute/pulse` into the synchronized public package set and
  removes its duplicate Fastly-conditioned bootstrap so provider-specific
  startup remains owned by `@pulse-compute/provider-fastly`.
- adds `--experimental-native-size` to provider-neutral compile and Native
  provider builds. The Native compiler owns the experimental size profile and
  the default remains unchanged.
- moves the fixed provider composition behind a neutral CLI facade. Concrete
  host operations and target policy are now composed from provider-owned
  modules, while Node remains the reference/smoke substrate.
- adds synchronous string logging through `ctx.log.error`, `warn`, `info`, and
  `debug`, including profile thresholds, Native pruning, a compact host ABI,
  provider-owned output, redaction, and four-mode conformance.
- completes direct Fastly JavaScript execution, provider capabilities, package
  effects, local tooling, deterministic source/deployment packaging, and
  downstream runtime compilation.
- seals full-target-support availability for Node and Fastly JavaScript without
  automatic fallback.
- adds revision-bound release reports, sixteen-shard evidence aggregation,
  offline Fastly Native/JavaScript candidates, and exact binary-patch replay.
- adds the bounded Crypto, JWT, and Entities packages to the synchronized
  18-package release catalog;
- synchronizes the Apache-2.0 package metadata, Beta documentation,
  exact `v1.0.0-beta.1` routes, and npm `beta` policy without assigning `latest`;
- performs no deployment or publication; those operations remain separately
  authorized release actions.

- `@pulse-compute/runtime` as the canonical application surface;
- static Router authoring with parameters, mounts, terminal middleware, fallthrough, and error lanes;
- whole-project analysis with explicit effects and continuations;
- schema-backed request, fetch, and response handling;
- provider-neutral portable Wasm and direct native Fastly realization;
- Node development, inspection, testing, and provider conformance;
- package-owned GRIP and asset lowering;
- generated, versioned documentation and guarded release candidates;
- explicit runtime-target support gates with no automatic fallback.

The Beta deliberately rejects unsupported Native source instead of
silently changing execution targets.
