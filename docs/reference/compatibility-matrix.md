# Provider and target compatibility

This page is the single compatibility matrix for the Pulse Release Candidate.
It records the tested source forms, provider bindings, target realizations, and
deployment boundary for the four explicit execution modes. The same managed
handler and Router contract applies in every column; target selection changes
the realization, not the application model.

For the exact TypeScript and JavaScript source subset behind these rows, see
[Managed handler TypeScript and JavaScript](./handler-authoring.md).

## Reading the matrix

- `Yes` means the form is part of the current contract and has focused
  cross-target evidence.
- `JS only` means the form may remain in an explicitly selected JavaScript
  application but makes Native lowering ineligible.
- `No` means the form is outside the managed Pulse contract even when the
  underlying JavaScript engine or provider offers it.
- A provider resource name, such as `Config Store`, names the realization
  selected by that provider/target cell. It does not expose the provider SDK to
  application code.

Pulse never changes columns automatically. A Native eligibility failure stops
the Native build; it does not authorize automatic JavaScript fallback.

## Source-form compatibility

| Source form | Node JS | Fastly JS | Node Native | Fastly Native | Notes |
|---|---:|---:|---:|---:|---|
| Async-shaped managed handler | Yes | Yes | Yes | Yes | Native erases the authoring wrapper; it does not link Promise, JSPI, or Asyncify semantics. |
| Static `Router` topology and terminal `next()` | Yes | Yes | Yes | Yes | Covers static `get`, `head`, `post`, `put`, `patch`, `delete`, middleware, mounts, parameters, trailing wildcard, fallthrough, and the error lane. |
| Root-only `Pulse.on` and non-HTTP event context | Yes | No | Yes | No | Node owns the bounded reference ingress. Fastly source remains inspectable but execution/build eligibility fails closed. |
| Awaited one-way `ctx.emit` acceptance | Yes | No | Yes | No | Static schema-bound frames only; no delivery, loopback, public bus, call surface, or target fallback. |
| Sequential awaits of trusted Pulse effects | Yes | Yes | Yes | Yes | JavaScript preserves source order. Native lowers effects and continuations and may group adjacent independent effects without changing results. |
| `await ctx.parallel({ fixed: effect })` | Yes | Yes | Yes | Yes | Requires a nonempty inline object with fixed non-index keys and fresh request-owned Pulse effects. |
| Bounded `ctx.effects({ max })` collection and flush | Yes | Yes | Yes | Yes | Literal capacity 1–32; one bounded build region and one explicit flush. Provider capability restrictions still apply. |
| Synchronous schema-bound `ctx.call` | Yes | No | Yes | Yes | Named imported project computation; selected HTTP/Router/managed callers only. No effects, nested calls or event dispatch. |
| Static `@pulse-compute/mcp/pulse` binding | Yes | No | Yes | Yes | Local Entities dispatch and bounded HTTP framing; Fastly JS cannot satisfy the required request deadline. Separate root and `/node` host adapters do not change this matrix. |
| Request metadata, route parameters, request state, logging, and response construction | Yes | Yes | Yes | Yes | These are synchronous managed surfaces; awaiting a proven synchronous value is redundant and may warn. |
| Schema-bound request, fetch, and response JSON | Yes | Yes | Yes | Yes | Schema and response-case IDs are literal project declarations. |
| Generic bounded JSON with `pulse.strict: false` | Yes | Yes | Yes | Yes | The plan records the generic host parser. Strict mode requires a declared schema. |
| Direct opaque response pass-through | Yes | Yes | Yes | Yes | Returnable, but not inspectable, iterable, buffered, transformed, or retained in userland. |
| Supported package-root Assets and GRIP calls | Yes | Yes | Yes | Yes | JavaScript runs the package implementation. Native accepts the package's synchronized, bounded lowerable subset. |
| Ordinary target-compatible JavaScript package API | Yes | Yes | No | No | JavaScript packaging must include a provider-compatible dependency. Native requires a trusted package-owned lowerer. |
| Arbitrary Promise construction or library await | JS only | JS only | No | No | Never valid inside `ctx.parallel`; Native reports the first eligibility boundary and never falls back. |
| Ambient `fetch`, timers, environment/process access, filesystem, sockets, or provider SDK | No | No | No | No | Use `ctx` effects and configured provider bindings. |
| General userland body streams, binary transforms, or background work | No | No | No | No | Structured reads are bounded, opaque bodies stay host-owned, and work ends with the request. |
| Incoming opaque request forwarding | Yes | No | Yes | Experimental | Explicit provider `bodyForwarding` and request deadline. Fastly Native admits one terminal static-backend POST with separate request/response limits. See [transport limits](../concepts/bodies.md#current-transport-limits). |
| Finite generated UTF-8 output | Experimental | No | Experimental | No | Explicit `generatedOutput` and deadline; installed Node output evidence remains separate from production-launcher qualification. |
| Finite incoming UTF-8 transforms | Experimental | No | Experimental | No | Explicit `bodyTransform` plus generated output/deadline; 64 KiB input, 256 KiB output, at most 4× expansion. Installed transform qualification is pending. |

## Provider and target realization

The application-facing source form stays the same across these cells. Text in a
cell names the provider-owned binding or artifact that realizes it.

| Capability | Node JS | Fastly JS | Node Native | Fastly Native | Notes |
|---|---:|---:|---:|---:|---|
| Canonical handler and Router execution | Yes | Yes | Yes | Yes | Shared handler, Router, context, effect, and result contracts. |
| Request and structured responses | Yes | Yes | Yes | Yes | Provider adapters preserve the canonical request/response model. |
| Single, sequential, and keyed-parallel fetch | Yes | Yes | Yes | Yes | Fetch is a `ctx` effect; no ambient fetch authority is implied. |
| Explicit JSON schemas and bounded generic JSON | Yes | Yes | Yes | Yes | Schema policy is project-owned and target-neutral. |
| Config reads | Test/dev binding | Config Store | Test/dev binding | Config Store | Exact names are resolved from the selected profile; no ambient fallback. |
| Secret reads | Test/dev binding | Secret Store | Test/dev binding | Secret Store | Secret values remain provider-owned and are redacted from diagnostics and logs. |
| KV `get` and `put` | In-memory binding | KV Store | In-memory binding | KV Store | Namespaces are explicit profile bindings. |
| KV versioned/conditional operations | In-memory reference | No | In-memory reference | Native KV hostcalls | Opaque generation tokens; uncertain writes may have committed. No implicit retry or durable Node storage claim. |
| KV listing and deletion | In-memory reference | No | In-memory reference | Native KV hostcalls | One bounded page per list; opaque cursor, provider-defined visibility and uncertain delete outcomes. Deployed acceptance remains separate. |
| Opaque pass-through | Yes | Yes | Yes | Yes | Bodies remain host-owned in all four modes. |
| S3 `head`, `getText`, `getBody`, `putText` | Yes | No | Yes | Yes | Bounded exact-key operations. `getBody` returns an opaque binary response with the documented HTTP subset; Fastly JS lacks required raw-header metadata. See [S3](../packages/s3.md). |
| Embedded Assets bytes | Node middleware | Unqualified | Native lookup | Native lookup | JavaScript `createAssets` embedded middleware is tested on Node; Native uses literal `embeddedManifest`. Fastly Native evidence is injected ABI proof, not deployment. See [Assets](../packages/assets.md). |
| Finite production HTTP launcher | `/server` | No | `/server` | No | Explicit supported export of `@pulse-compute/provider-node`. Forwarding/output/transforms/S3-body/blob-specific launcher qualification remains separate. See [Node deployment](../guides/deploying-node.md). |
| GRIP framing and configured broadcast | Yes | Yes | Yes | Yes | The package-root contract owns the portable operation shape. |
| `ctx.log` and redaction | Yes | Yes | Yes | Yes | Provider output format may differ; the level and redaction contract does not. |
| Reference event ingress and `ctx.emit` acceptance | Bounded Node adapter | No | Bounded Node adapter | No | Direct parity evidence only: FIFO ingress, exact-frame acceptance, no loopback, delivery promise, public bus, call surface, or automatic fallback. |
| Local execution evidence | Node lifecycle | Provider emulation | Canonical host | Controlled ABI host | Local proof is not production provider activation. |
| Deployment candidate | Source package | Source package plus downstream runtime Wasm | Node build | `bin/main.wasm` | A candidate records the selected target and does not contain an automatic fallback artifact. |
| Production deployment and activation | Host-operated | Human-operated | Host-operated | Human-operated | The Node launcher does not create infrastructure or supervise processes; Fastly reality, deployment, and activation remain explicit external gates. |

## Entities package

This table records measured behavior for the implemented
`@pulse-compute/entities` package. Release membership does not erase the
separate local execution and deployed-service acceptance boundaries.

| Entities capability | Node JS | Fastly JS | Node Native | Fastly Native | Notes |
|---|---:|---:|---:|---:|---|
| Static `EntityRouter` declarations | Yes | Yes | Yes | Yes | One literal router, first-party adapter, static registrations, named handlers, and one terminal binding. |
| Bounded JSON-RPC request execution | Measured | Measured | Measured | Measured | Fastly cells execute generated artifacts with Viceroy 0.20.1. |
| Declared input/output schema codecs | Measured | Measured | Measured | Measured | Selection precedes decode; only the selected schemas are available. |
| Managed handler effects | Measured | Measured | Measured | Measured | The shared corpus includes schema work, fetch, and stable negative cases. |
| Deterministic catalog and inspection | Yes | Yes | Yes | Yes | Catalog and redacted inspection are package-owned build artifacts. |
| Ordinary project build integration | Yes | Yes | Yes | Yes | Installed workflow coverage includes emitted catalogs and Native artifacts for both providers. |
| Ordinary project `test`/`dev` loading | Yes | Yes | Yes | Yes | The installed workflow covers all four profiles. Fastly uses provider emulation or a fixture ABI; this is not deployed-service qualification. |
| Automatic target fallback | No | No | No | No | Eligibility, measured execution, and release assignment remain separate claims. |

## Embedded data and scratch storage

[`ctx.resources`](../../API.md#ctxresources) and
[`ctx.workspace`](../../API.md#ctxworkspace) expose checked execution-owned
views, not arbitrary application buffers. Build admission, byte/scalar bounds,
lifetimes and numeric capacities have separate contracts. Configured deadlines
must be supported by the selected provider; Fastly JavaScript rejects request
deadlines. An injected JavaScript runtime proof does not establish downstream
Compute packaging or deployed acceptance.

## JWT and crypto packages

This table records the sealed Phase D and E behavior of the synchronized
`1.0.0-rc.1` JWT/crypto packages. Validation does not itself authorize npm
publication.

| Candidate capability | Node JS | Fastly JS | Node Native | Fastly Native | Notes |
|---|---:|---:|---:|---:|---|
| HS256 MAC verification | `runtime-builtin` | `runtime-builtin` | `guest-source:pulse-hmac-as` | `guest-source:pulse-hmac-as` | All cells consume one bounded corpus and return the same closed result categories. |
| ES256 signature verification | `runtime-builtin` | `runtime-builtin` | `guest-linked:pulse-es256-rustcrypto-p256` | `guest-linked:pulse-es256-rustcrypto-p256` | The 38-case matrix runs both JavaScript cells and both Native optimization artifacts per provider with exact failure parity. |
| Exact realization selection | Yes | Yes | Yes | Yes | Profile replacement is whole-value replacement; there is no array or object merging. |
| Disabled fallback | Yes | Yes | Yes | Yes | Missing capability, unavailable pins, and realization failures stop without choosing another backend or target. |
| Secret-safe realization reporting | Yes | Yes | Yes | Yes | Reports identify algorithms and realizations but never key, message, or authenticator bytes. |
| RS256 verification and JWT issuance | Web Crypto | Web Crypto | BearSSL i31 guest | BearSSL i31 guest | Exactly 2048/3072/4096-bit RSA, PKCS#1 v1.5/SHA-256; portable host fixtures, not deployed acceptance. |
| JWT issuance | HS256, ES256, RS256 | HS256, ES256, RS256 | HS256, ES256, RS256 | HS256, ES256, RS256 | Secret and clock authority remain request-owned; lifetime policy remains application-owned. |
| Prebuilt `guest-linked` unit required | No | No | ES256/RS256 | ES256/RS256 | Native HS256 remains first-party AssemblyScript in the primary module; Native ES256/RS256 share the pinned RustCrypto/BearSSL signature guest. |
| JWT verification | HS256, ES256, RS256 | HS256, ES256, RS256 | HS256, ES256, RS256 | HS256, ES256, RS256 | EdDSA remains unavailable; no failure changes algorithms, realizations, targets, or providers. |
| JWT authenticity before claims | Yes | Yes | Yes | Yes | Invalid authenticity exposes no claims and stops before clock, registered-claim, or schema authority. |
| Exact final-artifact execution | Package runtime | Compute artifact | Primary Native module | `bin/main.wasm` | Native cells execute the package-owned guest sources; JavaScript cells execute the exact selected runtime builtin. |

## Evidence and authority

Each row above is grounded in one or more of these current contracts or focused
proofs:

- **Managed surface and target support:** `HANDLER_SURFACE_DEFINITIONS`,
  `HANDLER_AUTHORING_MODES`, and `HANDLER_AUTHORING_POLICY_VERSION` in
  `wasm/packages/contracts/src/handler/surface-contract.js`.
- **Public TypeScript shape:** `packages/runtime/src/index.d.ts` owns the
  Promise-shaped handler, terminal `RouterNext`, context, effect, body, and
  result types.
- **Async, trusted await, ambient authority, and `ctx.parallel` boundaries:**
  `wasm/test/lowering/assert-canonical-api-lowering.cjs`.
- **Native source realization without Promise or Asyncify:**
  `wasm/test/compiled/assert-canonical-native-wasm.cjs`.
- **Four-mode behavior and target integrity:**
  `wasm/test/contracts/assert-four-mode-conformance.cjs` and
  `wasm/test/support/four-mode-conformance.cjs`.
- **JavaScript effect order and explicit parallel behavior:**
  `wasm/test/contracts/assert-javascript-effect-adapter.cjs`.
- **Router and context parity:**
  `wasm/test/contracts/assert-node-router-context-parity.cjs`.
- **Schemas, generic JSON, and body ownership:**
  `wasm/test/contracts/assert-schema-codecs.cjs`,
  `wasm/test/contracts/assert-fetch-projections-request-bodies.cjs`, and
  `wasm/test/runtime/assert-canonical-opaque-passthrough.cjs`.
- **Config, secrets, KV, exact bindings, and redaction:**
  `wasm/test/contracts/assert-config-secrets-kv-redaction.cjs`.
- **Assets and GRIP package-root support:**
  `wasm/test/compiled/assert-package-root-native.cjs`,
  `wasm/test/contracts/assert-grip-cross-target-conformance.cjs`, and the
  package runtime tasks registered in `wasm/test/suite/registry.cjs`.
- **Provider candidates and external reality boundary:** the Node/Fastly
  provider tasks in `wasm/test/suite/registry.cjs` and the mandatory Fastly
  reality gate declared by `release/pulse-release-manifest.json`.
- **Entities package:** static catalog and inspection proofs in
  `wasm/test/entities/assert-entities-catalog.cjs` and
  `wasm/test/entities/assert-entities-inspection.cjs`; orchestration boundaries
  in `wasm/test/entities/assert-entities-orchestration-demo.cjs`; and the shared
  four-mode Viceroy corpus in
  `wasm/test/entities/assert-entities-cross-target.cjs`. Ordinary installed
  lifecycle coverage is owned by
  `wasm/test/cli/assert-cli-entities-installed-workflow.cjs`.
- **Computation calls and MCP:** `wasm/test/callables/assert-callable-public.cjs`,
  `wasm/test/callables/assert-callable-javascript.cjs`, and
  `wasm/test/mcp/assert-mcp-native-binding.cjs`.
- **Embedded data and numeric storage:** `wasm/test/runtime/assert-binary-resource-execution.cjs`
  and the public resource/workspace contracts linked above.
- **Fastly forwarding and KV extensions:**
  `wasm/test/provider/assert-fastly-incoming-body-forwarding.cjs`,
  `wasm/test/provider/assert-fastly-conditional-kv.cjs`, and
  `wasm/test/provider/assert-fastly-kv-list-delete-installed.cjs`.
- **JWT/crypto packages:** the corpus in
  `packages/crypto/conformance/hs256.json` and
  `wasm/test/crypto/assert-crypto-cross-target-conformance.cjs`.
  Candidate-specific reports must come from the exact tested source. A historical
  seal or an ignored local report path is not current release evidence.

`wasm/test/docs/assert-compatibility-matrix.cjs`, invoked by the documentation
regression test, checks matrix structure, current target cells and cited source
owners. Runtime behavior remains covered by the owning tests above.

## Related reference

- [Managed handler TypeScript and JavaScript](./handler-authoring.md)
- [Release Candidate scope](../preview-scope.md)
- [Node build and execution](../guides/deploying-node.md)
- [Fastly deployment candidates](../guides/deploying-fastly.md)
- [Diagnostics and remediation](./diagnostics.md)


RS256 and ES256 can share a Native artifact. Linked SHA/HMAC and schema
composition uses explicit initialization within the fixed 2 MiB memory;
JWT-02.3 requires installed execution of the independent and combined cells.
Fastly Native still requires one JWT verification algorithm per artifact.
Fastly JavaScript S3 remains ineligible for its raw-header limitation.
See [JWT](../packages/jwt.md) for canonical key limits and
[Crypto](../packages/crypto.md) for private-key timing and memory assumptions.
