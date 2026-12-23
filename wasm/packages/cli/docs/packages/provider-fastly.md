# `@pulse-compute/provider-fastly`

**npm:** [`@pulse-compute/provider-fastly`](https://www.npmjs.com/package/@pulse-compute/provider-fastly)

`@pulse-compute/provider-fastly` supplies typed Fastly project configuration,
canonical capability lowering, direct JavaScript execution, local conformance
runtimes, Native and JavaScript Compute target generation, and an explicit
Fastly CLI boundary.

Install it only in projects that select the Fastly provider.

The Native platform-capabilities compiler defaults to a 4 MiB final-Wasm budget
(4,194,304 bytes, inclusive). Configure a different positive safe integer byte
count in the selected profile:

```ts
fastly: {
  build: { name: 'my-app', maxWasmBytes: 8388608 }, // 8 MiB
}
```

The `fastly()` facade accepts `fastly({ maxWasmBytes: 8388608 })` and projects it
into the same `build.maxWasmBytes` field. Zero, negative, fractional, nonnumeric,
and unsafe integer values fail with `PULSE_FASTLY_MAX_WASM_BYTES_INVALID`.

This is a Pulse build guard, not a Fastly service limit or a runtime-memory
allowance. It applies to newly compiled and reused Native artifacts. Modules
above it fail with `PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_WASM_TOO_LARGE`
and the observed/configured byte counts; modules within it still require valid
Wasm and the expected host ABI. No unlimited setting or runtime allocation
change is implied. The option does not control JavaScript-target packaging.

For Native build settings, see [Native build optimization](../reference/native-build-optimization.md).

## Install

```bash
npm install @pulse-compute/provider-fastly@1.0.0-rc.1
```

## Configure a project

<!-- pulse-doc-source: examples/05-fastly-capabilities/.pulse/config.ts -->
```ts
import { defineConfig } from '@pulse-compute/pulse'

export default defineConfig((scope) => ({
  pulse: {
    entry: 'src/index.ts',
    tests: 'tests/pulse.harness.ts',
    defaultProfile: 'local',
    strict: true,
  },
  local: {
    host: 'fastly',
    target: 'native',
    outDir: 'dist',
    apiBase: scope.config('API_BASE'),
    apiToken: scope.secret('API_TOKEN'),
    dev: {
      config: { API_BASE: 'https://api.example.com' },
      secrets: {
        API_TOKEN: 'local-example-secret',
        GRIP_TOKEN: 'local-grip-secret',
      },
      kv: {
        sessions: { 'session:123': { userId: 123 } },
      },
      fetches: {
        'https://api.example.com/users/7': {
          value: { id: 7, name: 'Ada' },
        },
        'POST https://publisher.example.com/publish': {
          status: 202,
          value: { accepted: true, messageId: 'message-1' },
        },
      },
    },
    fastly: {
      bindings: {
        configStore: 'app_config',
        secretStore: 'app_secrets',
        kv: { sessions: 'app_sessions' },
        backends: {
          'https://api.example.com': 'api_backend',
          'https://publisher.example.com': 'publisher_backend',
        },
        dynamicBackends: false,
        grip: {
          publishEndpoint: 'https://publisher.example.com/publish',
          publishBackend: 'publisher_backend',
          authentication: {
            scheme: 'bearer',
            secretRef: 'GRIP_TOKEN',
          },
        },
      },
      build: { name: 'pulse-fastly-capabilities-example' },
    },
  },
}))
```
<!-- /pulse-doc-source -->

The provider maps logical origins and stores used by canonical handler calls to Fastly deployment resources. Local values and fixtures do not create or populate deployed resources.

## Configuration groups

The root `fastly()` helper supports:

- Config Store and Secret Store names;
- logical KV namespace to Fastly KV Store mappings;
- origin to backend-name mappings;
- explicit dynamic-backend policy;
- GRIP/Fanout hold and publish bindings;
- package name, description, and authors;
- local network-fetch policy.

See [Project configuration](../reference/project-config.md#fastly-provider-options) for field-level defaults, precedence, and constraints.

### Native dynamic backends

Set `fastly.bindings.dynamicBackends: true` to allow ordinary Native fetches to
select runtime origins. This uses the existing opt-in and requires the Fastly
Dynamic Backends service capability on a deployed service. Configured canonical
origin mappings take precedence; internal explicit effect bindings take first
precedence. With the opt-in disabled, existing static selection is unchanged.
With it enabled, an unmapped runtime origin never falls back to a different
configured backend. S3, GRIP control endpoints and experimental body forwarding
retain their static binding requirements.

Native dynamic selection accepts absolute ASCII HTTP/HTTPS URLs with DNS names,
and canonical dotted-decimal IPv4 over HTTP. Ports must be 1–65535. Credentials,
IPv6, HTTPS IP literals, Unicode/IDNA (including `xn--` labels), numeric host
aliases, backslashes, whitespace and malformed authorities are rejected before
dispatch. Runtime origin lookup uses this same parser; a statically bound effect
retains its existing URL handling. JavaScript uses the SDK/WHATWG URL path and
may admit additional host forms.

Scheme and DNS case and default ports are normalized. A DNS trailing dot remains
part of identity. Paths and queries are preserved; fragments are removed. Host
comes from the URL authority, including a nondefault port, and overrides an
authored Host header for dynamic destinations. HTTPS uses the URL DNS hostname
for certificate verification and SNI with normal platform trust. This opt-in adds
no certificate bypass, custom CA, redirect following or retry policy.

At most 32 registrations may be attempted per request, including failures and
successive effect collections. Repeated requests to a canonical origin reuse its
registered name without spending another attempt. This limit is separate from
the existing 32-member collection limit. The registry survives continuation
resumption and is cleared at invocation completion. Host-side network resources
remain owned by the platform; no unregister or remote cancellation is promised.
Registration runs inside the existing request/fetch deadline, before outbound
request/body handles are allocated. Failure never falls back to another backend
or target. Invalid/unsupported dynamic URLs produce a bounded 400 response;
unavailable capability, registration failure or exhausted attempts produce a
bounded 500 response with remediation text, without echoing the URL.

Native artifact inspection records the active policy, static runtime mappings,
required registration import and eligibility limits. Reusing an artifact with
different dynamic selection bindings requires rebuilding. Disabled builds, and
builds in which all fetches are statically bound, emit no dynamic helper, registry
or registration import. Public/installed multi-origin acceptance, deployed
entitlement, connection reuse and production overhead qualification remain
separate release gates; local or injected-host success does not establish them.

## Build outputs

The active `.pulse/config.ts` profile selects one target explicitly:

```bash
pulse build ./my-app
```

### Fastly Native

`target: 'native'` compiles the provider-neutral plan and emits generated
`src/main.as.ts` plus compact `bin/main.wasm` importing the required `fastly_*`
hostcalls directly. It contains no JavaScript runtime image or `pulse_host`.
Clock-dependent capabilities import WASI `clock_time_get`; enabled Native logging
imports `fd_write` for redacted, best-effort stdout by default. Configure
`fastly.bindings.logEndpoint` (or `fastly({logEndpoint: 'application-events'})`)
to select a named production stream through `fastly_log`; JavaScript uses the
SDK Logger for the same provider configuration. Named records are bounded at
65,536 UTF-8 bytes, with no retries or stdout fallback. Create the endpoint
separately and verify receipt at its destination. See [logging behavior](../guides/fastly-capabilities.md).

The compiler avoids boxed arithmetic temporaries in proven numeric loop regions
for schema and stub builds without linked guests, and for schema-inactive builds
using the selected crypto guest. Schema-active linked builds remain excluded,
even with JSON cache arena elision. This does not reclaim general scalar handles
or change memory limits. Unlinked bounded read-loop builds retain the original
cumulative charges for eliminated temporaries, including cache admissions and
the exact exhaustion boundary. Linked budgeted plans remain boxed.
See [numeric loop regions](../architecture/current-contracts.md#native-numeric-loop-regions).

The canonical Native platform driver caps each invocation at 1,024 cumulative
effect requests, including repeated loop visits and all requested group members.
The next request fails before dispatch (state error 1007, stage 170); this is a
fixed runtime policy, not a provider configuration field. Per-visit tickets fence
result injection, and terminal driver return invalidates pending work. The
artifact records `pulse.effect-invocation.v1` in `effectInvocations`. Existing
monotonic request deadlines span the whole invocation. See the
[PS2 lifecycle contract](../architecture/current-contracts.md#read-loop-invocation-lifecycle-ps2)
for the managed-host boundary. Plans with bounded read loops also enable the
[PS3 memory policy](../architecture/current-contracts.md#native-read-loop-memory-containment-ps3):
64 MiB of cumulative accounted retention, 1,048,576 value/edge units, and a
256 MiB ceiling on unlinked Wasm linear memory. Exceeding the accounting budget
closes the invocation and traps with memory error 1010; values remain valid for
the request lifetime. PS4 provider and application qualification remains open.

Conditional KV (`getVersioned`, `insertIfAbsent`, `compareAndSwap`) uses this
Native path and the existing logical KV bindings. It preserves generation tokens
without numeric narrowing, stages a bounded Pulse JSON envelope, and distinguishes
confirmed rejection from unconfirmed dispatch. Pending completion and body reads
use readiness selection with a monotonic deadline. Read bodies are closed; expired
pending operations remain owned by invocation teardown, with no rollback promise.
Fastly JavaScript remains explicitly incomplete for these operations. See
[conditional KV](../concepts/effects-and-continuations.md#conditional-kv) for the
portable contract. The generated-Wasm corpus is local evidence; it does not replace
deployed cross-location acceptance. The legacy JavaScript fixture runner does
not realize Native conditional KV; it reports a configuration failure. Exercise
these operations through generated Wasm or the Compute execution lane.

For [expiring writes](../concepts/effects-and-continuations.md#expiring-kv-writes),
Native validates integer seconds before opening a store. A single insert
carries the unchanged envelope, the TTL and either ADD for `insertIfAbsent`
or OVERWRITE for `putExpiring`. An apparent predicate conflict on OVERWRITE
returns `unknown` with reason `protocol`. Ordinary ADD and generation CAS
keep their original masks. Storage duration is independent of request and
operation deadlines. Physical cleanup can lag expiry. Check application
deadlines on every use and require a successful ADD before reusing a key.

The required conditional KV acceptance task is `kv-conditional-acceptance`.
It builds and installs exact tarballs and executes their Native artifact through
Fastly CLI/Viceroy; an unavailable engine fails the task. Viceroy 0.21.0 currently
fails the missing-key CAS contract: it creates the key instead of returning
`conflict`. A September 12, 2026 standalone Rust SDK probe on deployed Fastly
rejected CAS on both never-created and deleted keys, which remained absent.
This resolves the live missing-key concern for those cases and distinguishes it
from the Viceroy defect. The required local gate still fails, and full Pulse
deployed cross-location acceptance remains pending the isolated development
environment. The [K4 acceptance record](https://github.com/pulse-compute/pulse/blob/latest/wasm/test/kv/K4.md)
retains both captures and their scope. Neither that standalone probe nor passing
injected-host or portable tests clears the full acceptance gates.

The Native `ctx.req.headers` snapshot is a cached, immutable array of name/value
pairs. Names are lowercased; repeated values remain separate pairs in their
per-name order, including empty values. Enumeration is lazy and bounded to
256 pairs and 64 KiB of UTF-8 name/value bytes, counting a terminator for each
name and value. An incomplete, malformed or oversized host result fails the
request before later effects or a success response; it never returns a partial
snapshot. This is a provider read limit, not a configurable HTTP ingress limit.
`ctx.req.header(name)` and fetched `response.header(name)` return the first value
using a case-insensitive name lookup. An absent header returns `undefined`; a
present empty value returns `""`. Native lookup hostcall failures or malformed
host results terminate the request with an explicit 500 response before later
effects, while preserving the original hostcall error for diagnostics.

### Compute execution metadata

Native and JavaScript HTTP handlers and middleware can read three synchronous
fields. Direct reads select the `fastly.execution` capability. Other providers
reject that requirement at build time.

| Field | Fastly source | Meaning |
| --- | --- | --- |
| `ctx.fastly?.pop` | `FASTLY_POP` | POP executing this Compute instance |
| `ctx.fastly?.region` | `FASTLY_REGION` | Geographic region of that POP |
| `ctx.fastly?.traceId` | `FASTLY_TRACE_ID` | Fastly sandbox identifier for correlating logs |

```ts
app.get('/health', async ctx => {
  const pop = ctx.fastly?.pop || 'unknown'
  const trace = ctx.fastly?.traceId || 'unknown'
  ctx.log.info('health pop=' + pop + ' trace=' + trace)
  return ctx.text('ok')
})
```

Portable contexts and mocks can omit `fastly`. In strict TypeScript, use
`?.` after `fastly` as shown above. Each field is a read-only `string | undefined`.
The provider reads [Fastly's execution environment](https://www.fastly.com/documentation/reference/compute/ecp-env/)
independently of incoming headers. A sandbox can handle multiple requests, so
retain a separate request ID when correlating individual requests. POP and
region describe the executing service, including when its caller is a relay.
They do not describe the visitor.

A build with no reads adds no environment imports. Native snapshots the three
fields on first access, with at most 128 environment entries and 8 KiB total.
JavaScript reads each field on first access. Missing, empty or invalid values,
ordinary host errors and over-limit snapshots yield `undefined`. Each value
allows up to 64 visible ASCII characters. Local runtimes without Compute
metadata yield `undefined`, while Viceroy supplies simulator values.

Pulse adds no headers, log fields or cache keys automatically. If a diagnostic
response needs this data, add headers after cache retrieval and keep per-request
identifiers out of shared cached responses.

### Client geolocation

Fastly Native and JavaScript HTTP handlers and middleware can read two
optional strings. Direct reads select `fastly.geo` independently of
`fastly.execution`. Node targets reject this requirement at build time.

| Field | Fastly geo field | Accepted form |
| --- | --- | --- |
| `ctx.fastly?.geo.countryCode` | `country_code` | Two uppercase ASCII letters, such as `JP` |
| `ctx.fastly?.geo.region` | `region` | One to three uppercase ASCII letters or digits, such as `01` |

```ts
app.get('/health', async ctx => {
  const country = ctx.fastly?.geo.countryCode || 'unknown'
  const subdivision = ctx.fastly?.geo.region || 'unknown'
  ctx.log.info('country=' + country + ' subdivision=' + subdivision)
  return ctx.text('ok')
})
```

`ctx.fastly?.region` describes the executing POP. `ctx.fastly?.geo.region`
describes the approximate location of the connecting client, which may be
a relay or shield. Use the country alongside the subdivision. Treat these
values as observations and keep them out of authorization decisions.

The first read snapshots both fields for the request, including misses.
Native looks up the downstream IPv4 or IPv6 address with a 4 KiB response
limit. JavaScript reads the Compute event's client geo record. Missing or
invalid fields yield `undefined` independently. A failed lookup or oversized
Native record leaves both fields undefined. Pulse ignores forwarding headers
for this lookup and exposes neither the peer address nor the full record.
There are no automatic changes to headers, logging or cache keys.

### Device classification

Fastly Native and JavaScript HTTP handlers and middleware can read three
independent `boolean | undefined` hints derived from the request's User-Agent.
Direct reads select `fastly.device`. Node targets reject this capability at
build time. With no device reads, Native omits the lookup import and the
JavaScript bootstrap omits `fastly:device`. The underlying JavaScript engine
can still contain the device host import. Neither target performs a lookup
on a path that skips the device fields.

| Field | Meaning when true |
| --- | --- |
| `ctx.fastly?.device.isMobile` | Fastly classifies the device as mobile |
| `ctx.fastly?.device.isTablet` | Fastly identifies a tablet |
| `ctx.fastly?.device.isBot` | Fastly identifies a bot |

```ts
app.get('/health', async ctx => {
  const mobile = ctx.fastly?.device.isMobile
  const signal = mobile === undefined ? 'unknown' : mobile ? 'yes' : 'no'
  ctx.log.info('mobile=' + signal)
  return ctx.text('ok')
})
```

A tablet can have both `isMobile` and `isTablet` set to `true`. Each flag can
be unknown independently. An `isMobile` value of `false` does not establish
that the client is a desktop. A caller can choose its User-Agent,
so use these hints for observation and keep them out of authorization and
bot enforcement. Pulse adds no headers, log fields or cache keys automatically.

The first device read snapshots all three flags for the request. A missing,
empty, unrecognized or over-4-KiB User-Agent, or a failed lookup, leaves
the flags undefined. Native also caps the host record at 4 KiB. JavaScript
uses the Fastly Device SDK. The snapshot exposes only the flags. Local
Viceroy tests can map synthetic agents in `local_server.device_detection`.

### Native request-timeout diagnostics

Timeout diagnostics are a build-time opt-in, disabled by default. Set
`timeoutDiagnostics: true` alongside `maxDurationMs` in the Fastly provider
configuration (or `fastly({ maxDurationMs: 10000, timeoutDiagnostics: true })`).
Enabling diagnostics requires a configured request budget and the Native target.
Rebuild when changing the setting or reusing an older artifact that lacks it.
Bounded waits are selected independently. Reaching a wait cutoff without
exhausting the request budget emits no timeout record.

When omitted or `false`, no diagnostic state, probe-header read, conditional-KV
timing samples, timeout record or diagnostic-only imports are generated. The
configured request deadline and its HTTP behavior remain active independently.

With diagnostics enabled, expiry attempts one
newline-terminated `pulse.request-timeout.v1` JSON record, at most 1,024 UTF-8
bytes, through the selected logging sink. The snapshot precedes timeout cleanup.
Successful requests emit no timeout record. Logging failures, zero progress and
short writes are not retried and do not change the response; host traps and
allocation exhaustion remain outside this best-effort guarantee.

Send an optional `X-Pulse-Probe-Id` containing a lowercase UUID v4 to correlate
an operator request journal with the record. A fixed-size header read ignores
missing, malformed, oversized and failed values, recording `probeId: null`.
This caller-supplied ID is untrusted correlation, grants no authority or time,
and is not echoed into response headers. No authorization, JWT, body, URL,
resource key or idempotency key is serialized.

| Fields | Interpretation |
| --- | --- |
| `elapsedMs`, `budgetMs` | Observed monotonic elapsed time and the existing budget. Unreliable elapsed time is `null`; observing it does not advance the deadline. |
| `requestElapsedAtDispatchMs`, `effectElapsedMs` | For native conditional KV (`getVersioned`, both `insertIfAbsent` forms, `putExpiring`, `compareAndSwap`, `list`, `delete`), elapsed request time at hostcall entry and elapsed time from that entry to the timeout snapshot. Both are `null` without a matching live invocation ticket and reliable samples, for pre-admission expiry, or for other effect kinds. |
| `timeoutStage`, `errorStage` | Timeout checkpoint 260 and the preserved primary error stage, which may differ. |
| `effectIndex`, `effectKind`, `attribution` | Known checkpoint, sole live ticket, or unattributed when ambiguous. This does not establish which dependency caused the delay. |
| `programCounter` | Root guest counter, meaningful only against this exact compiled artifact. Effect indices likewise are not stable across builds. |
| `pendingCount`, `pendingCountScope` | Live effect tickets, not host-resource counts. Scope is `effect-tickets`. |
| `pendingMode`, `pendingActive` | Local slot mode while its invocation ticket is live; active is 1 only for an observed async slot. Stale slots are ignored. |
| `phase` | 0: general checkpoint; 1: before effect admission; 2: wait checkpoint; 3: settlement entry. |
| `dispatchState`, `settlementState` | Local observations only: `not-started`, `async-slot-observed` or `unknown`; `unsettled`, `settlement-entered` or `no-live-ticket`. |
| `remoteAcceptance` | Always `unknown`. Timeout and local settlement do not prove a dispatched write's remote outcome. |

The diagnostic leaves the configured deadline, HTTP timeout status/body/headers,
retries and acceptance semantics unchanged. An opted-in request adds one bounded
header read and bounded per-effect timing slots. Conditional KV dispatch adds an
observational monotonic clock read immediately before its lookup/insert/list/delete
hostcall. The sample excludes preceding validation, encoding and body preparation;
effect elapsed includes dispatch, readiness/wait and subsequent time up to the
snapshot, not isolated remote service latency. Repeated effect sites use their
current invocation ticket, and request reset invalidates earlier samples. Clock
failure or regression only omits these fields and never mutates the deadline or
primary error. This is internal diagnostic timing; KV return types and beta.11's
separate opt-in fetch timing remain unchanged. Expiry adds a snapshot,
observational clock read and best-effort log
write. Delivery at a live log destination and performance overhead require
separate measurement. Retain the exact artifact identity when interpreting a
record and reconcile uncertain writes using the application's existing rules.

### Fastly JavaScript

`target: 'javascript'` emits a deterministic, self-contained source closure:

```text
src/index.js
src/application.js
fastly.toml
package.json
pulse-esbuild.config.js
pulse-fastly-javascript-candidate.json
pulse-fastly-javascript-deployment.json
pulse-fastly-javascript-source-package.json
```

The closure pins `esbuild` and `@fastly/js-compute`, bundles the reachable Pulse
application and package implementations, and contains no Pulse Native artifact.
The generated build first produces `dist/index.js`, then the pinned Fastly
JavaScript compiler produces `bin/main.wasm`. Candidate, source-package,
deployment, and top-level manifests agree on the selected `fastly-javascript`
target and retain `automaticFallback: false`.

The release gate builds the source closure twice, compares its bytes, and
successfully invokes the pinned downstream compiler. The resulting runtime Wasm
is bound to the candidate by SHA-256. Wizer-owned runtime snapshot bytes are not
claimed byte-reproducible; the Pulse-owned closure and deployment metadata are.

Provider selection is configuration-owned. Removed public `--provider` and
`--source-only` flags are rejected with stable diagnostics.

Use:

```bash
pulse doctor ./my-app --json
```

to inspect compiler and Fastly CLI readiness before a release build.

## Local conformance and external reality

For Fastly Native, `pulse test` and `pulse dev` use the provider’s local
canonical runtime. For Fastly JavaScript, they use explicit provider emulation
and the same provider-owned bundled application closure. Both paths use
configured values, fixtures, and optional network fetch; neither silently runs
through the Node provider.

The native provider module is checked by the explicit reality profile through an inspected local Compute launcher. `PULSE_FASTLY_BIN` selects CLI-owned `fastly compute serve --file`; `PULSE_VICEROY_BIN` selects direct `viceroy serve` when no explicit Fastly CLI launcher is selected. Both are documented in [Environment variables](../reference/environment.md#pulse-fastly-bin).

The Fastly reality gate proves Native local host-ABI compatibility through real
HTTP requests covering schemas, configuration, secrets, KV persistence,
named-backend fetch, opaque bytes, repeated headers, and GRIP hold/publish. The
JavaScript candidate gate proves downstream runtime compilation but does not
invoke `fastly compute serve`. Neither gate claims that remote resources or a
deployed Fastly service are healthy; remote deployment remains separately
unvalidated.

Fastly JavaScript is generally available under the full-target-support policy:
all declared runtime, capability, packaging, four-mode, tooling, and offline
candidate gates are satisfied. General availability is a supported-target
statement, not evidence that a particular candidate was deployed.

## Public entry points

| Entry point | Purpose |
|---|---|
| `@pulse-compute/provider-fastly` | Typed `fastly()` project configuration. |
| `@pulse-compute/provider-fastly/contract` | Canonical descriptor and lowering-plan integration. |
| `@pulse-compute/provider-fastly/runtime/canonical-api-runtime` | Local canonical runtime used by project execution. |
| `@pulse-compute/provider-fastly/build/canonical-target` | Fastly source/target writer. |
| `@pulse-compute/provider-fastly/testing/fastly-cli` | Explicit Fastly CLI discovery and serve boundary. |

Other exported compiler/runtime subpaths are compatibility or implementation surfaces and do not gain the same application-facing promise.

## Handler isolation

Application source continues to import only `@pulse-compute/runtime` and supported package facades. The provider plan records:

```json
{
  "providerSpecificUserland": false,
  "providerSdkUserland": false,
  "capabilityDiscoveryFromUserland": false
}
```

Do not import Fastly SDK objects into canonical handlers. Bindings belong in project configuration.

## Current limitations

- The official `fastly` shorthand resolves this package's explicit
  `./toolchain` export. That narrow bootstrap is not automatic plugin
  discovery, self-registration, or a lowerer extension API.
- Local fixtures do not provision Fastly resources.
- Offline candidate validation does not deploy, activate, or publish a Fastly service.
- Dynamic backends are disabled unless explicitly enabled.
- GRIP requires the documented Fanout/publish bindings for the operations used.
- Full userland stream processing and provider SDK escape hatches remain
  outside the Release Candidate.

## Related documentation

- [Fastly deployment candidates](../guides/deploying-fastly.md)
- [Fastly config, secrets, and KV](../guides/fastly-capabilities.md)
- [GRIP and Fanout](../guides/grip.md)
- [Contracts and providers](../concepts/contracts-and-providers.md)
- [Add a core provider](../contributing/adding-core-provider.md)
- [Fastly diagnostics](../reference/diagnostics.md#toolchain-diagnostics)
