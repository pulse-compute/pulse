<!-- pulse-doc-meta:start
owner: docs-platform
status: active
last-reviewed: 2026-07-25
review-by: 2027-01-25
pulse-doc-meta:end -->

# Package lowerer contract reference

This reference defines the versioned trusted package-lowerer protocol for
first-party and third-party packages. External packages need no monorepo
registration, package-specific pin, or equality with Pulse's npm version.
Compatibility is determined by the exact supported protocol versions below.

Use [Pulse-aware package authoring](./pulse-aware-packages.md) first. A package
owns its JavaScript facade and the Native subset that its lowerer implements.
The release catalog describes Pulse's own packages, not an external admission
allowlist. Package authors remain responsible for their own target claims.

Manifests and builders execute as trusted build dependencies in the compiler's
Node process. They can access its filesystem, environment, and other Node APIs.
There is no sandbox, provenance check, resource quota, or isolated failure
boundary. Installing a package that declares a lowerer is a build-time trust
decision. The immutable invocation envelope describes supported inputs; it does
not constrain what trusted JavaScript can access.

## Application support and protocol compatibility

The versioned manifest, invocation, result, canonical operation, and provider
requirement contracts are the compatibility boundary. Internal implementation
modules and new compiler hooks are not additional public extension surfaces.

## Canonical owner map

The present-tense owner for each stage is:

| Concern | Canonical repository owner |
|---|---|
| Product role, target modes, and conformance IDs | `packages/<feature>/pulse.package.json` |
| Application API and JavaScript implementation | `packages/<feature>/src/` and its package exports |
| Package manifest and builder entry | `packages/<feature>/pulsewasm.manifest.cjs` and `packages/<feature>/pulsewasm.compiler.cjs` |
| Manifest validation and trust contract | `wasm/packages/contracts/src/library/manifest.js` |
| Manifest discovery and trusted builder loading | `wasm/packages/library-kit/src/compiler/handler-library-contracts.js` |
| Reachable package/symbol ownership | `wasm/packages/compiler/src/project/package-reachability.js` |
| Per-module syntax recognition | Trusted `packages/<feature>/pulsewasm.compiler.cjs` builder |
| Builder invocation/result envelopes | `wasm/packages/contracts/src/package/package-contract.js` and `wasm/packages/library-kit/src/compiler/handler-library-contracts.js` |
| Canonical package operation, lowering bundle, and provider-requirement record | `wasm/packages/contracts/src/package/package-contract.js` |
| Recognition and whole-project orchestration | `wasm/packages/compiler/src/spine/package-operation-seam.js` |
| Feature operation and payload vocabulary | `wasm/packages/contracts/src/<feature>/contracts.js` |
| Provider-neutral whole-project composition | `wasm/packages/compiler/src/canonical-project-compiler.js` |
| Provider capability and target realization | `packages/provider-<id>/src/` |
| Public support and package availability | `release/pulse-release-manifest.json` |

Assets and GRIP are synchronized release references:
`packages/assets/pulse.package.json`,
`packages/assets/pulsewasm.manifest.cjs`,
`packages/assets/pulsewasm.compiler.cjs`,
`wasm/packages/contracts/src/assets/contracts.js`,
`packages/grip/pulse.package.json`,
`packages/grip/pulsewasm.manifest.cjs`,
`packages/grip/pulsewasm.compiler.cjs`, and
`wasm/packages/contracts/src/grip/contracts.js`.

JWT is the current cryptographic-composition reference:
`packages/jwt/pulse.package.json`,
`packages/jwt/pulsewasm.manifest.cjs`,
`packages/jwt/pulsewasm.compiler.cjs`, and
`wasm/packages/contracts/src/jwt/contracts.js`. It composes HS256 and ES256
through `@pulse-compute/crypto`; external packages may use the same versioned contracts.

This owner map is the detailed package-lowering companion to
[Current architecture contracts](../architecture/current-contracts.md). Update
the owning source, conformance, and this reference together when the protocol
changes.

## Contract pipeline

```text
reachable module graph
  → package binding and contract selection
  → trusted manifest discovery
  → package-owned static recognition
  → canonical package operations
  → whole-project capability envelope
  → provider plan and binding validation
  → JavaScript execution or Native target realization
```

The reachable graph chooses participating package contracts and attributes
their imported symbols. Recognition then runs per reachable project module.
The project graph resolves the installed or workspace package at each import,
including nested dependencies, before loading its declaration. Unrelated
installed manifests are not executed by graph compilation. Explicit inventory
tools may enumerate declared lowerers. There are no dynamic registration hooks.

## Protocol constants

| Contract | Value |
|---|---|
| Manifest version | `pulsewasm.lowerable-library-manifest.v2` |
| Manifest kind | `pulsewasm.lowerable-library-manifest` |
| Builder protocol | `pulsewasm.lowerable-compiler-builder.v1` |
| Builder invocation | `pulse.package-builder-invocation.v1` |
| Builder result | `pulse.package-builder-result.v1` |
| Canonical package operation | `pulse.canonical-package-operation.v1` |
| Package lowering bundle | `pulse.package-lowering-bundle.v1` |
| Provider requirement record | `pulse.provider-requirement-record.v1` |
| Required trust | `build-dependency` (`first-party` is a legacy alias) |
| Canonical provider plan | `pulse.canonical-provider-plan.v1` |
| Canonical provider contract | `pulse.canonical-provider-contract.v1` |

Package-specific contract, plan, artifact, and payload versions are owned by their corresponding shared contract modules.

## Package discovery declaration

A lowerable package declares the manifest path in `package.json`:

```json
{
  "pulse": { "contract": "./pulse.package.json" },
  "pulsewasm": {
    "manifest": "./pulsewasm.manifest.cjs"
  }
}
```

The manifest file, compiler builder, built facade, and sidecar must be included by `package.json.files` and available from an extracted npm tarball.

## Required manifest fields

The validator requires these paths:

| Field | Meaning |
|---|---|
| `version` | Locked manifest schema version. |
| `contractId` | Stable feature contract identity. |
| `npmPackage` | Package that owns the facade and builder. |
| `lowerableSubpath` | Exact application import recognized by the compiler. |
| `facade.namespace` | Canonical namespace used by the facade. |
| `facade.symbols` | Non-empty static symbol list. |
| `modes.typescript.entry` | Normal package TypeScript/JavaScript entry. |
| `modes.jsEngine.entry` | Manual JavaScript engine entry. |
| `modes.wasm.sidecar` | Package-owned AssemblyScript sidecar path. |
| `modes.wasm.lowerings` | Non-empty facade-symbol to sidecar-symbol mappings. |
| `compiler.version` | Builder protocol version. |
| `compiler.entry` | Package-relative CommonJS builder module. |
| `compiler.export` | Exported builder function name. |
| `compiler.builderOwner` | Must equal `npmPackage`. |
| `compiler.trust` | `build-dependency`, or the legacy `first-party` alias. |

The manifest may also document public runtime symbols, compiler inputs, artifact filename, host capabilities, protocol owner, and feature policy.

## Representative manifest

```js
'use strict'

module.exports = Object.freeze({
  version: 'pulsewasm.lowerable-library-manifest.v2',
  kind: 'pulsewasm.lowerable-library-manifest',
  contractId: 'pulse.example',
  npmPackage: '@pulse-compute/example',
  lowerableSubpath: '@pulse-compute/example',
  facade: Object.freeze({
    namespace: 'example',
    import: '@pulse-compute/example',
    symbols: Object.freeze(['emit']),
  }),
  compiler: Object.freeze({
    version: 'pulsewasm.lowerable-compiler-builder.v1',
    entry: './pulsewasm.compiler.cjs',
    export: 'buildExampleLoweringPlan',
    artifact: 'example-lowering-plan.json',
    builderOwner: '@pulse-compute/example',
    trust: 'build-dependency',
  }),
  modes: Object.freeze({
    typescript: Object.freeze({ entry: './dist/index.js' }),
    jsEngine: Object.freeze({ entry: './dist/index.js' }),
    wasm: Object.freeze({
      mode: 'wasm-sidecar',
      sidecar: './as/index.as.ts',
      lowerings: Object.freeze([
        Object.freeze({
          tsSymbol: 'example.emit',
          asSymbol: 'pulse_example_emit',
          callShape: 'literal-topic-message',
          hostCapabilities: Object.freeze(['example']),
        }),
      ]),
      hostCapabilities: Object.freeze(['example']),
    }),
  }),
})
```

## Validation rules

The manifest validator additionally enforces:

- non-empty string identities and paths;
- a valid facade symbol array;
- static `tsSymbol` and `asSymbol` values for each lowering;
- valid optional public API symbol arrays;
- owner equality between `npmPackage` and `compiler.builderOwner`;
- supported builder protocol and explicit build-dependency trust;
- normalization of TypeScript, JavaScript-engine, and Wasm mode objects.

A manifest validation error prevents builder execution. The manifest itself is
trusted executable code and is loaded before that validation. Its `npmPackage`
and `compiler.builderOwner` must match package.json; product metadata identity,
trust, and authoring subpaths must agree. Duplicate contract/import owners fail.
Declared files must remain inside their package after resolving symlinks.

Package versions are independent of Pulse's release. Unknown manifest or builder
protocol versions are rejected explicitly. Normal application dependency
resolution chooses installed versions; Pulse requires no additional package pin.
No declaration grants a new provider capability: emitted requirements must still
be supported by the selected provider.

## Builder resolution

The generic library kit resolves:

1. the package manifest record;
2. its package-relative compiler entry;
3. the named export;
4. the trust and owner declaration;
5. shared library contracts.

It invokes the builder with this exact shared field set:

```js
{
  version,
  cwd,
  workspaceRoot,
  sourcePath,
  sourceText,
  sourceFile,
  typescript,
  manifest,
  libraryContracts,
  packageCompilerBuilder: {
    owner,
    entry,
    export,
    trust,
  },
  generatedBy,
  routePlan,
  schemaBundle,
}
```

The top-level envelope and normalized data values are immutable. `sourceFile`
and `typescript` are the only compiler-owned syntax references; no `Program`,
type checker, language service, cache, CLI configuration, provider object,
target descriptor, runtime object, or resolved secret crosses the seam.
Builders should tolerate either `sourceText`/`sourcePath` or the supplied
`sourceFile` according to their maintained tests.

## Builder result

A successful package invocation is normalized before compiler orchestration:

```js
{
  version: 'pulse.package-builder-result.v1',
  contractId: 'pulse.example',
  npmPackage: '@pulse-compute/example',
  lowerableSubpath: '@pulse-compute/example',
  artifact: { /* package-owned, versioned, owner-checked */ },
  contributions: {
    canonicalEffects: [],
    canonicalIntrinsics: [],
    resultAdapters: [],
    schemaReferences: [],
    cryptoRequirements: [],
    realizationArtifacts: [],
    guestUnits: [],
  },
  diagnostics: [],
  warnings: [],
  hasErrors: false,
}
```

Exact artifact fields beyond shared ownership/status metadata remain
package-contract-owned. Compiler orchestration consumes only the normalized
`contributions` fields; it does not fall back to package artifact entries.
Unknown result fields, owner/version mismatches, provider/compiler object
bleed, and disagreement between diagnostics and `hasErrors` fail at this
receiving boundary.

## Terminal Native application contribution

A trusted package manifest may additionally name `compiler.nativeApplicationExport`
in the same compiler module. This internal hook applies only to a recognized
terminal package application. It does not change package discovery or trust.
The input is `{ plan, managedHandlerNativeBundle, schemaBundle }`; it contains
static compiler facts and no provider instance or runtime values.

The builder returns `pulse.package-native-application.v1` with matching
`contractId`, `package`, and `intrinsic`, `automaticFallback: false`, generated
`source` and `sourceHash`, canonical `effects`, `continuations`, `capabilities`,
and a Native codec `manifest`. The compiler binds this contribution into the
Native plan and requires one terminal `package.application` return with no
additional handler bodies. Source hash and effect/continuation tables must agree.
The selected provider must explicitly declare the matching
`package-native-application` realization before ordinary project compilation.

The contribution uses `effectFailure: 'package-completion'` and exports
`pulse_package_set_effect_failure(index)`. Managed hosts authenticate failure
settlement using the same single-use effect tickets as successful results.
The package receives no host exception detail and owns its failure response.
This versioned contribution does not enable arbitrary compiler hooks.

## Canonical package effect

A package effect passed into provider planning has this conceptual shape:

```js
{
  version: 'pulse.canonical-package-effect.v1',
  contractId: 'pulse.example',
  package: '@pulse-compute/example',
  import: '@pulse-compute/example',
  kind: 'example.emit',
  providerKind: 'example',
  operation: 'emit',
  capability: 'example.emit',
  result: 'ack',
  placement: 'statement',
  resource: { kind: 'literal', value: 'updates' },
  payload: { topic: 'updates', message: 'ready' },
  range: { start: 100, end: 142 },
  loc: { file: 'src/index.ts', line: 5, column: 3 },
}
```

Required semantics:

- the effect uses the shared canonical-effect version and exact allowed fields;
- `contractId`, `package`, and `import` exactly match the selected manifest;
- `kind`, `operation`, and `capability` agree with contract vocabulary;
- `resource` and `payload` contain normalized, serializable data;
- `result` identifies the normalized result class;
- source range/location points to the author call;
- no provider-specific object or lowering name appears in the effect.

The shared package contract converts this effect into the exact versioned
canonical operation, derives deterministic identity/order, sorts capability
sets, clones immutable data, and rejects unknown fields. The compiler
orchestrates that normalizer; it does not redefine the operation, lowering
bundle, catalog, or provider-requirement identities.

## Diagnostics

Package builders use source-located internal diagnostics for unsupported facade syntax. The contract module should own stable internal code names and payload status vocabulary.

When a package failure is surfaced through the public CLI, the CLI wraps it in [`PULSE_PACKAGE_LOWERING_FAILED`](../reference/diagnostics.md#pulse-package-lowering-failed). Provider-visible missing capability or binding failures use their corresponding public `PULSE_*` entries.

Do not publish internal `PULSEWASM_*` proof codes as stable public diagnostic URLs unless they are deliberately promoted into the public catalog.

## Sidecar lowering declaration

Each `modes.wasm.lowerings[]` entry binds a TypeScript facade symbol to a stable AssemblyScript export:

```js
{
  tsSymbol: 'example.emit',
  asSymbol: 'pulse_example_emit',
  callShape: 'literal-topic-message',
  hostCapabilities: ['example'],
}
```

The sidecar should expose the declared `asSymbol`, call stable named host imports, and remain free of application-level discovery or provider SDK logic.

## Compiler-core separation

The generic loader may contain protocol terms such as manifest, builder, trust, and contract. It must not contain feature strings such as `grip.hold`, `assets.lookup`, or the example package import.

A release test should inspect generic loader/compiler source to enforce that separation for each new lowerer.

The late package-operation seam receives canonical operations, not a
package-specific source AST or source text. Package-specific syntax recognition
belongs to the trusted builder before provider planning; provider-specific
lowering belongs after the complete capability envelope is known.

## Provider contract

Package effects emit provider-neutral requirements. After the complete
reachable program exists, compiler/provider eligibility validates those
requirements through the canonical provider descriptor. The provider must map
every required capability, plus any result capability such as
`opaque.pass-through`.

Package lowerer code must not choose `node.*`, `fastly.*`, backend names, store names, or deployment resources. Those belong to the provider plan.

## Compatibility status

The protocol identifiers above define supported compatibility independently of
npm package versions. Existing `first-party` declarations remain accepted.
Changes to these envelopes require an explicit protocol revision and receiving
validator support; an external package cannot negotiate an unknown protocol by
matching Pulse's release number. Test against each compiler version you claim.

General compiler hooks, untrusted-code isolation, and automatic runtime
capability registration remain outside this contract. The existing prebuilt
guest-unit and provider-realization contracts keep their own restrictions.

## Related documentation

- [Pulse-aware package authoring](./pulse-aware-packages.md)
- [Package-owned lowering concept](../concepts/package-owned-lowering.md)
- [Add a first-party package-owned lowerer](./adding-first-party-lowerer.md)
- [Package support policy](../packages/README.md)
- [Implementation packages](../packages/implementation-packages.md)


## Trusted package runtime bindings

A reachable trusted lowerer can contribute a private `package-runtime-wasm`
realization artifact and canonical `package.invoke` effects. This is an additive
runtime contract, independent of the static prebuilt guest-link contract and
npm release versions. No package-name registration is required. The initial
provider is Node, for explicitly selected Native and JavaScript targets;
Fastly does not implement this capability.

The package owns its facade, protocol, policy, literal configuration, Wasm and
fixtures. The provider owns HTTP capture, time, secret lookup and cryptography.
Applications trust the package's executable build dependency and runtime Wasm;
this mechanism is not an untrusted-code sandbox or CPU preemption boundary.
Existing first-party runtime definitions remain valid and unchanged.

### Definition and artifact

`@pulse-compute/runtime/package` accepts a definition with exact version
`pulse.package-runtime-definition.v1`, a scoped `package`, `contractId`,
`providerKind: 'package'`, and exactly one operation:

```js
operations: {
  invoke: { kind: 'package.invoke', capability: 'package.invoke', result: 'string' }
}
```

`effect(ctx, 'invoke', payload)` still requires the actual live managed context.
The exact payload is `{ artifact, binding, operation, configuration }`; all are
static strings. The compiler rejects dynamic runtime inputs and requires the
same package/contract's artifact, declared operation and configuration. The
result is a UTF-8 string of at most 65,536 bytes; the package defines its format.
Request execution, effect limits, continuation settlement and cancellation are
shared with existing effects. No ambient registration or current request exists.

A realization artifact has exactly these fields:

```js
{
  version: 'pulse.package-runtime-binding.v1',
  id: 'vendor.protocol:profile',
  package: '@vendor/protocol',
  contractId: 'vendor.protocol',
  kind: 'package-runtime-wasm',
  mediaType: 'application/wasm',
  data: {
    abi: 'pulse.package-wasm.v1',
    wasm: 'CANONICAL_BASE64',
    sha256: 'LOWERCASE_HEX_SHA256',
    operations: [{
      name: 'verify', configuration: 'PACKAGE_DEFINED_STATIC_POLICY',
      capabilities: ['http.snapshot', 'time.wall-clock', 'crypto.sha256', 'crypto.hmac-sha256']
    }]
  }
}
```

The canonical validator lives in `@pulse-compute/wasm-contracts/package/runtime-binding`.
It checks owner identity, supported versions, unique operations (1–16), known
capabilities, configuration (8,192 characters maximum), canonical base64 and
hash, actual Wasm imports/exports and memory declaration. Artifacts are at most
1 MiB. There must be one defined, unshared 32-bit memory with an explicit maximum
of at most 32 pages (2 MiB); imported memories and ambient host imports fail.
Conflicting artifact IDs fail compilation. Wasm is a separate instance per
operation; it is not linked into the application's guest memory.

The package builder receives the compiler's TypeScript API as `input.typescript`
for inspection of its provided source file. This adds no provider, key, project
configuration, TypeScript program or language-service authority.
Crypto requirements must also be emitted through the existing package-owned
`cryptoRequirements` contribution. Native explicitly selects the existing
Crypto guest-source byte primitives; JavaScript explicitly selects its
runtime-builtin byte backend. Native never runs JavaScript protocol logic or
falls back to JavaScript crypto.

### Provider grant and HTTP authority

`node.bindings.packages` maps up to 32 literal binding names to records:

```js
{
  package: '@vendor/protocol', contractId: 'vendor.protocol',
  artifact: 'vendor.protocol:profile', operations: ['verify'],
  secret: 'PROTOCOL_KEY', keyId: 'local-key', keyVersion: '1',
  trustDomain: 'tenant-a', origin: 'https://api.example.test'
}
```

The provider checks package, contract, artifact, allowed operation and exact
configuration before invoking Wasm. Wire metadata cannot select a secret name.
Only the provider reads the named secret; UTF-8 key material is 32–4,096 bytes
and never enters effect inputs or protocol memory. The host HMAC verification
command uses constant-time comparison. This first version requires a named key
and HTTP origin even for operations using fewer capabilities.

`origin` is an explicit trusted HTTPS termination setting. The operator must
ensure the transport serves that external origin; this setting is not inferred
from `Host`, forwarded headers, a normalized URL, or a client assertion. The
Node adapter retains original method, origin-form target, ordered field
instances and exact buffered body before creating its Web Request. Limits are
128 fields, 16,384 bytes per value and target, 131,072 combined name/value bytes,
and 65,536 body bytes. Non-ASCII field bytes, absolute/authority/asterisk targets,
fragments, backslashes and opaque/transforming bodies are refused.

The optional provider-driver `capturePackageRequest` hook returns the versioned
`pulse.provider-package-http.v1` envelope with host execution `options` and
`close()`. Node uses branded, request-owned captures; passing an application
record cannot mint one. CLI HTTP development and built Node launchers capture
and close them automatically. Launcher operators supply `packageBindings`
explicitly; project development settings and secret values are not imported
into a production launcher. HTTP fixture tests that bypass transport must
supply a capture through the host integration API. The low-level
`@pulse-compute/provider-node/runtime/package-operations` export is host
integration, not a portable application facade.

Outbound signing is a host integration operation: the host freezes the exact
intended message, captures it with direction `outbound`, invokes the package,
and installs returned fields before sending. No generic send transaction or
proof of a later send is provided. Inbound server captures cannot be relabeled
by an application's payload. Hosts must close direct captures in `finally`.

### Wasm ABI and lifetime

The only allowed imports are `(i32) -> i32` `pulse_package.input_len`,
`(i32, i32, i32) -> i32` `pulse_package.input_read` and optional `env.abort`.
Input reads copy bytes into package memory and return a length, or `-1` when
undeclared/unavailable. Input slots are:

| Slot | Content | Required host capability |
|---|---|---|
| 0, 1, 2 | Configuration, operation, reserved `{}` | None |
| 3–6 | Original method, origin target, scheme, authority | `http.snapshot` |
| 7 | LE u32 field count, then LE u32 length + ASCII bytes for each name and value | `http.snapshot` |
| 8 | Exact body bytes | `http.snapshot` |
| 9 | One nonnegative integer epoch-seconds sample | `time.wall-clock` |
| 10–12 | Key ID, key version, trust domain | `crypto.hmac-sha256` |
| 13 | `inbound` or `outbound` | `http.snapshot` |

Exports are `memory`, `start(): i32`, `resume(length: i32): i32`, and zero-argument
i32 accessors `buffer`, `capacity`, `output_ptr`, `output_len`, `aux_ptr`,
`aux_len`. Pointers are byte offsets in the private memory. Buffer capacity is
65,536–262,144 bytes. `start`/`resume` return a command: 0 completes with UTF-8
output, 1 hashes output with SHA-256, 2 signs output with HMAC-SHA256, 3 verifies
output using the 32-byte tag at the auxiliary pointer. Commands 1/2 write 32
result bytes at `buffer`; command 3 writes one byte (0 or 1). The host then calls
`resume` with that length. At most four crypto commands run per operation and
all output/crypto inputs are at most 65,536 bytes. Every pointer is bounds-checked.

The host checks request activity and capture lifetime before and after async
work and before resumption. Late values never resume or settle a cancelled
request. Key staging, input/output copies, returned crypto bytes and the whole
private Wasm memory are wiped on completion/failure once host work settles.
Provider errors use fixed codes/messages. Native traces and JavaScript effect
observations exclude payloads and results for these operations, regardless of
package-supplied redaction declarations. Returned application responses remain
application-owned output. This contract does not preempt a looping trusted Wasm
function or promise transactional rollback.

JavaScript source packages with runtime artifacts carry an optional hashed
`pulse.package-runtime-artifacts.v1` record. Native artifacts retain the existing
private realization artifact container. Node launchers validate stored hashes
before execution; packages without these artifacts retain their prior layout.

Focused evidence: `node wasm/scripts/run-wasm-tests.cjs --task package-runtime
--task provider-toolchain --task external-lowerers --task package-exports` and
`packages/runtime/test/package-runtime.test.ts`. Protocol-specific parity and
host integration fixtures remain in the independent protocol package.

## Bounded package HTTP completion

`pulse.package-native-application.v2` extends the terminal application contract
with `terminalFailure: 'package-http-v1'` and finite `requestLimits`
(`maxDurationMs`, `maxRequestBytes`). The selected provider must explicitly
realize that package. Its duration may only shorten the host request budget.
The required `pulse_host.package_http_version` import returns 1; older managed
hosts reject the import. The v1 Entities application remains unchanged.

A v2 guest exports `pulse_package_http_failure(kind)`, returning a pointer to
bounded JSON response data. Kinds 1/2/3 mean interruption, oversized input and
invalid input encoding. The function performs no I/O or effect settlement.
Providers retain cancellation, close pending invocations and deliver this
package-owned terminal framing. They never pass exception detail to the guest.
The ordinary result/continuation ABI remains version 2.

Entities' trusted compiler composition seam validates original AST registrations
and the supplied terminal binding, preserving source ranges and schema/handler
ownership. Its Native component builder contributes dispatch, codecs and managed
continuations with package-owned transport hooks. MCP supplies its HTTP protocol
at those hooks. The internal JavaScript transport export uses the same Entities
operation pipeline; detached schema descriptions include declared IDs only.

## Host-extension contribution v1

The `hostExtensions` contract on `@pulse-compute/wasm-contracts/provider/toolchain`
normalizes a reserved `realizationArtifacts` kind. This is a Native build-time
contribution and admission contract. Fastly Native implements its bounded
`terminal-request-backend.v1` service through the existing driver lifecycle.
Node and JavaScript targets do not advertise it; the wire contract alone grants
no execution authority. See the [terminal service contract](../architecture/current-contracts.md#fastly-native-terminal-service).
The existing trusted manifest, reachable graph selection, and package builder
remain its only discovery path. Package names and npm versions are independent
of Pulse releases; exact protocol versions determine compatibility.

| Record | Exact fields |
| --- | --- |
| Envelope | `version: pulse.host-extension.v1`, package-prefixed unique `id`, `kind: host-extension`, `mediaType: text/assemblyscript`, `package`, `contractId`, `data` |
| Data | `target`, owned `operation`, `service` (`terminal-request-backend.v1` or `returning.v1`), returning-only `definition` and optional `runtime`, inline `source`, lowercase SHA-256 `sha256`, package-owned `entry`, `imports` |
| Target | Exact `provider`, `target: native`, `targetId` |
| Function import | `module`, `name`, ordered `parameters`, ordered `results` |
| Optional provider target `hostExtensions` | `version: pulse.host-extension-admission.v1`, `protocols`, `services` |

For [returning effects](../architecture/current-contracts.md#fastly-native-returning-effect-admission),
use the existing `@pulse-compute/wasm-contracts/provider/toolchain` export.
The trusted external lowerer supplies the following data to
`hostExtensions.returning.binding(definition, entry)`. Use its return value
as the contribution's entire `data` record.

```js
const definition = {
  id: 'sensor.v1',
  operation: 'sample',
  inputs: [{ name: 'channel', type: 'number' }],
  variants: [{ status: 'ready', fields: [{ name: 'ok', type: 'boolean' }] }],
  imports: [{ module: 'sensor', name: 'measure', parameters: ['i64'], results: ['f32'] }]
};
const data = hostExtensions.returning.binding(definition, '__sensor_sample');
```

The example tests admission with a synthetic ABI. It carries no host
execution grant. The selected package owns its manifest, declarations,
import binding, diagnostics and effect ranges. No registry change is needed.

| Definition | Rules |
| --- | --- |
| `id`, `operation` | Versioned package service such as `sensor.v1` and its exact operation. One package, contract and service per returning plan. |
| `inputs` | 1–16 ordered, unique names typed `string`, `number` or `boolean`. An optional paired `from` operation and `field` require a direct reference to a previously bound result with a matching field type. |
| `variants` | 1–16 distinct status tags with up to 16 additional named scalar fields each. String fields may constrain `values` to 1–32 distinct literals. |
| `imports` | Ordered ABI declarations. The first uses the entry symbol. Subsequent declarations append an underscore and the import name. |
| `wait` | Optional per-operation record for bounded readiness. Requires runtime source. Omit it for an ordinary synchronous operation. |

For example, a synthetic sensor operation can declare
`wait: { version: 'bounded-wait.v1', capMs: 150, reserveMs: 250 }`.
Both numbers are required whole milliseconds from 0 through 30,000. The
cap limits the operation's wait and the reserve leaves time within the
original request deadline for continuation. A zero cap requests no blocking.
These example values are specific to the fixture. There are no defaults,
per-call overrides or new handler parameters.

Keep pending and acquired host handles inside the trusted implementation.
In a plan selecting a wait, no package operation may declare
`fastly_async_io.select`, `fastly_async_io.is_ready` or
`wasi_snapshot_preview1.clock_time_get`. The provider supplies the baseline.
Final import audit and CLI replay require the exact select and monotonic
clock signatures as well as every package declaration. Changing the wait
record changes the source identity and the reviewed grant. Bounded reports
include the recomputed `hostAudits[].returningGrantSha256` for comparison
with the reviewed pin. This digest does not prove project approval.

Only readers that explicitly understand this version can select or audit
the operation. A pinned Fastly Native build requires a request budget and
the returning driver. Import declarations alone cannot execute a wait.

Use a literal resource equal to `definition.id`, empty payload, `variable`
placement, `object` result and consecutive `package-call-argument` indexes
from 1 after the handler context. The package resolves calls by lexical
symbol and retains authored locations. A field reference establishes lexical
provenance only. Runtime ownership and consumption require an execution binding.

For experimental Fastly Native execution, a trusted package can supply
self-contained AssemblyScript as a third argument to `binding`. Each operation
provides `<entry>_run(...inputs): PulseResult` and `<entry>_dispose(): void`.
Inputs map to `string`, `f64` and `bool` in order. Return `new PulseResult(status)`
and add fields with `.text(name, value)`, `.numeric(name, value)` or
`.flag(name, value)`. Check `pulseReturningActive()` between calls. Dispose runs
once per selected operation, including operations on untaken branches.
Fastly Native disposes before downstream send. If the send path is skipped,
ordinary invocation close performs the cleanup instead. A slow disposer can
consume the remaining request budget and turn a normal response into a 504.
Keep disposal bounded and handle resources that were never acquired or have
already been released. A trap can prevent cleanup.

For a bounded operation also define `<entry>_skip(): PulseResult`. Return
a declared variant without starting host work. The driver calls this in
place of `_run` if less than one whole millisecond is available. At entry
time `S` it clamps the cap to the time left before the original deadline
minus the reserve, then adds the allowance to `S` in signed nanoseconds.
It checks for overflow when establishing the request deadline.

In `_run`, pass one private pending handle to
`pulseReturningWait(pending: i32): string` after successful dispatch.
The helper borrows the handle once. It subtracts dispatch time, rounds
the remaining allowance down to whole milliseconds and never selects with
zero. A second attempt fails the invocation. The package maps the helper
outcome to its own declared result and owns resource cleanup.

| Helper outcome | Package responsibility |
| --- | --- |
| `ready` | Consume the ready handle according to the host ABI. |
| `skipped` | Less than one tick remains after dispatch. Release the pending handle. |
| `timeout` | Select timed out or readiness reached the cutoff. Release the pending handle. |
| `error` | Handle invalid input, a failed select or an invalid index. Release any outstanding handle. |
| `closed` | Clean up only. The request cannot deliver a result to application code. |

Readiness at the cutoff is late. Hard request expiry takes precedence
over every soft outcome. The driver checks again before settlement,
resume and response handoff. Only the handler chooses how to continue
after a live soft outcome. A timed select can occupy the invocation and
does not interrupt other host calls or guarantee time for continuation.
The independent sensor in `wasm/test/support/returning-sensor.cjs`
demonstrates the package side of this contract.

A package that must hold a host resource across an awaited effect may use
the following optional Fastly Native helpers.

- Call `pulseReturningHold(key)` after the host assigns the resource.
  Supply the validated canonical key. An empty string means refusal. Release
  any newly acquired resource in that case. One successful hold is allowed
  per invocation, including after consumption.
- Pass the returned reference unchanged through a string field of
  `PulseResult` and a matching `from` / `field` input. Only the original
  reference in this Wasm instance carries authority. Copying or serializing
  the text cannot transfer it. Never persist the reference or expose it as
  an application credential.
- Call `pulseReturningTake(key, reference)` before dispatch. A mismatch
  returns false and leaves the original right intact. Success consumes
  it immediately. Detach the package's resource before using or closing it.
  The driver revokes an unconsumed reference before calling the package's
  dispose functions. Dispose must release the resource without another take.

For best-effort cleanup, pass each host status to
`pulseReturningCleanup(status: i32)`. It returns the supplied status and
latches a failure on any nonzero value, including during disposal. The
failure bit alone does not change the response or replace a prior error.
The returning module exposes the bit through
`pulse_fastly_returning_cleanup_failed()`. No host details enter the flag.
Use the read-only `PulseResult.status` to preserve an existing failure when
cleanup also fails. The package decides how to report a failed close after
a successful operation. Never retry a mutation solely because its outcome
is unknown. Synchronous waits can exceed the budget before the next
`pulseReturningActive()` check. A trap can prevent any further checks.

Runtime source is limited to 65,536 UTF-8 bytes per operation. No module
syntax, decorators, external declarations or private provider references.
The helper sets `definition.runtimeSha256`. Review code and imports together.
Compute the profile pin from the distinct reviewed contributions selected
for the application, excluding baseline imports.

```js
const policy = hostExtensions.composeImportPolicy([], reviewedContributions);
const returningSha256 = hostExtensions.returning.grant(policy.contributions);
```

Store the reviewed literal in `fastly({ returningSha256, maxDurationMs })`
or `fastly.bindings.returningSha256` with `fastly.maxDurationMs` in a profile.
A changed operation set, owner, schema, ABI or runtime requires fresh review.
Never derive approval automatically from whatever package is installed.
The digest identifies trusted code. It provides no isolation within the
generated module. Reports include only the definition and digests.

The generated source digest commits the complete definition. The import policy
and report retain that definition for source-free validation and comparison.
Keep values and secrets out of all declaration fields. The preliminary
`cache-text.v1` service from CACHE-01 is now a package definition ID under
`returning.v1`. Rebuild experimental fixtures with the new definition. Old
terminal contributions and reports retain their format.

Records are plain data with no unknown, hidden, symbol, or accessor fields.
Arrays are dense data arrays. Static identifiers use ASCII letters, digits,
`_`, `@`, `.`, `/`, `:`, and `-`, begin with a letter, digit, `_`, or `@`, and
contain at most 256 characters. The artifact ID starts with its exact npm package
name and `:` followed by a nonempty suffix. Its package and contract must match
the selected manifest, and the lowering bundle must retain that selected owner.
Validation happens before generic carrier cloning can erase invalid properties.

Source is nonempty and at most 65,536 UTF-8 bytes. Its exact bytes determine its
SHA-256. Module `import`/`export` tokens and `__pulse_`/`__Pulse` private identifiers
are excluded, including in comments. An entry starts with `__`, then an ASCII
letter, followed by at most 127 letters, digits, or underscores, and cannot use
those reserved prefixes. This is validation of a trusted contribution, not a
source sandbox. The service implementation must separately validate its calling
convention, placement, and authority semantics before generating executable code.

There are 1–64 unique module/name import declarations per contribution, each
with at most 32 parameters and one result from `i32`, `i64`, `f32`, `f64`.
Selection accepts at most 256 host contributions. For every used canonical
`host.extension` effect, it requires exactly one matching package, contract,
operation, and target triple, plus the exact advertised protocol and service.
Missing advertisement denies admission. Unknown versions and services are rejected.
Repeated use sites select one contribution; duplicate IDs, ambiguous matches,
conflicting owners, and selected entry-symbol collisions fail. Selection and
policy identities use deterministic code-point ordering. Generic operations and
unused contributions grant no imports.

`composeImportPolicy(providerBaseline, selected)` computes the ceiling before
examining emitted Wasm. The explicit provider baseline retains every declared
MVP import kind (`function`, `table`, `memory`, `global`), with up to 4,096 baseline
entries. Contributions add only function imports, cannot redeclare any baseline
module/name, and may share an import only with the same scalar signature.
`pulse.host-extension-import-policy.v1` records the complete ceiling, baseline
hash, contribution identities/source hashes, declared signatures, and policy hash.
These hashes identify content; they do not establish publisher trust.

`auditWasm(bytes, policy)` validates policy identity and the actual Wasm binary,
checks every observed import against the precomputed module/name/kind ceiling,
and requires every contributed function import with its exact declared signature.
The provider's existing final-Wasm audit remains mandatory for exports, memory,
features, and start policy. This import audit neither reconstructs permission
from observed imports nor replaces that final audit. Stable failures use
`PULSE_HOST_EXTENSION_` with `INVALID`, `PROTOCOL`, `OWNER`, `TARGET`, `SOURCE`,
`CONFLICT`, `SIGNATURE`, or `IMPORT` suffixes.
