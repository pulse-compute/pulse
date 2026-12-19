# Node build and execution

Pulse exposes Node Native and Node JavaScript as explicit targets over the same
provider-neutral application contract. The public `@pulse-compute/provider-node/server`
integration launches a trusted build in a production HTTP process. The Release Candidate does not install a process manager, create
infrastructure, or publish a managed Node service.

## Configure the Node provider

The hello example is a source-bound Node Native project:

<!-- pulse-doc-source: examples/01-hello-json/.pulse/config.ts -->
```ts
import { defineConfig } from '@pulse-compute/pulse'

export default defineConfig((_scope) => ({
  pulse: {
    entry: 'src/index.ts',
    tests: 'tests/pulse.harness.ts',
    defaultProfile: 'local',
    strict: true,
  },
  local: {
    host: 'node',
    target: 'native',
    outDir: 'dist',
    dev: { host: '127.0.0.1', port: 8787 },
  },
}))
```
<!-- /pulse-doc-source -->

Select JavaScript deliberately by changing only the target:

```ts
local: {
  host: 'node',
  target: 'javascript',
  outDir: 'dist',
}
```

Target choice belongs to the profile. Pulse does not retry a failed Native
selection as JavaScript.

## Validate the application

Use the normal lifecycle:

```bash
pulse doctor
pulse test
pulse dev
pulse build
```

`test` and `dev` execute through the selected Node target's provider-owned local
lifecycle. They prove the configured application and local inputs; they do not
create a production process or remote service.

## Node Native candidate

With `target: 'native'`, `pulse build` emits:

```text
canonical-program.json
canonical-handler.cjs
canonical-native-plan.json
canonical-native.wasm
pulse-build.json
```

The Wasm imports the provider-neutral `pulse_host` contract. The build manifest
records the Node Native target, compiler identity, imports/exports,
optimization profile, provider requirements, and artifact hashes.

The production launcher loads the build manifest, verifies the plan, Wasm and
package artifact hashes, and validates the Native ABI before readiness. It generates
schema preflight codecs once per loaded build and reuses them across requests and
launcher restarts. Codec ownership stays with that launcher; separate builds do
not share a global cache. Each request still owns a fresh Wasm instance, memory,
Native codec bridge and effect lifecycle. It never loads `canonical-handler.cjs`
or falls back to JavaScript.

## Node JavaScript candidate

With `target: 'javascript'`, `pulse build` emits a deterministic CommonJS
package containing:

```text
index.cjs
package.json
application/
pulse-build.json
pulse-javascript-application-plan.json
pulse-javascript-source-package.json
schema-json-registry.json       # when schemas are active
schema-json-codecs.cjs          # when schemas are active
```

The package contains the reachable application graph and exact reachable Pulse
dependencies. It contains no Pulse Native Wasm, AssemblyScript source, Native
plan, or automatic fallback.

`index.cjs` exports the packaged Pulse application. The production launcher
loads it and its schema codecs through the Node provider. Build inputs and
JavaScript dependencies are trusted executable code; this is not a sandbox.

## Inspect the candidate

```bash
pulse inspect --artifact ./dist/pulse-build.json --json
```

Check:

- `configuredTarget` and `providerTarget.target`;
- `automaticFallback: false` for JavaScript;
- Native import/export and optimization identity, or JavaScript source-package
  identity;
- schema registry and codec identity when active;
- the project entry and output root;
- target-support and project-eligibility evidence.

## Production launcher (NODE-01)

Install the exact matching `@pulse-compute/provider-node` version alongside the
build and its dependencies. Launch using only the public integration export:

```js
// server.cjs — host integration, outside the Pulse application graph
const { createNodeLauncher } = require('@pulse-compute/provider-node/server');
const launcher = createNodeLauncher({
  target: 'native', // or 'javascript', matching pulse build
  buildDir: require('node:path').resolve(__dirname, 'dist'),
  host: '0.0.0.0', port: 8080,
  maxDurationMs: 10000, shutdownTimeoutMs: 10000,
  config: { environment: 'production' },
  secrets: { apiToken: process.env.APP_API_TOKEN || '' },
  networkFetch: true,
});
async function main() {
  await launcher.start();
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, async () => {
      const result = await launcher.close();
      if (result.forced) process.exitCode = 1;
    });
  }
}
main().catch(() => { console.error('Node launcher startup failed'); process.exitCode = 1; });
```

`node server.cjs` is the production entry. It does not compile, watch source,
load `.pulse/config.ts`, or copy `dev` credentials. Pass production bindings and
budgets explicitly. Unknown options and invalid bounds fail before listening.
There are no hidden environment defaults, installed signal handlers, or calls
to `process.exit` in the launcher.

| Option | Default | Bounds / meaning |
| --- | --- | --- |
| `target`, `buildDir` | Required | Exact `native` or `javascript` build directory |
| `host`, `port` | `127.0.0.1`, `8787` | Explicit bind address; port 0–65535 (0 is ephemeral) |
| `readinessPath` | `/_pulse/ready` | Reserved GET/HEAD path, outside application routing |
| `maxDurationMs` | 10000 | 1–30000 ms across body admission, effects, continuations and response completion |
| `shutdownTimeoutMs` | 10000 | 1–30000 ms drain deadline |
| `headersTimeoutMs`, `keepAliveTimeoutMs` | 10000, 5000 | 1–30000 ms, Node HTTP admission / idle connection timers |
| `maxRequestBodyBytes`, `maxFetchBodyBytes` | 65536 each | 1–2097152 bytes, structured ingress / structured fetch |
| `maxEffects` | 128 | 1–65536 request-owned effects |
| `maxConcurrentRequests`, `maxConnections` | 128, 512 | 1–65536 per process; overload receives 503 or connection rejection |
| `networkFetch` | false | Explicit outbound HTTP effect authorization |
| `strict` | true | Strict structured JSON policy; profile values are not loaded |
| `config`, `secrets` | Empty | Host-owned string records; never derived from request headers |
| `kv` | Empty | Process-local reference KV seed; reset on restart, not durable storage |

`createNodeLauncher` validates and snapshots the trusted build. `start()` resolves
only after listening; `status()` reports lifecycle, address, build identity and
active request count without credentials. The readiness endpoint returns 200
only while ready, and bypasses the application concurrency limit. Bind failure
rejects startup without claiming readiness. Readiness proves local initialization,
not availability of downstream services.

`close()` immediately withdraws readiness and stops new connections. It drains
admitted requests, then aborts remaining request authority and destroys sockets
at the shutdown deadline. Its result distinguishes graceful from forced close.
Repeated start/close calls are idempotent in their respective states; start while
draining rejects. After close resolves, `start()` opens a fresh host generation
for the same build and resets reference KV. This is not hot reload: use a new
process for a new build, credentials or application module state. A process
supervisor owns crash restart, activation and rollback.

Budgets and drain revoke Pulse-owned asynchronous work; they cannot preempt
synchronous JavaScript/Wasm, stop arbitrary JavaScript dependency side effects,
or prove rollback of an already dispatched write. Use process-level resource
limits and a supervisor kill deadline as well. The launcher sends generic HTTP
errors and never returns exception messages or secrets to the client.

The launcher's observation records use a fixed allowlist of effect names.
Both start and settlement records preserve `crypto.verifyMacText` and
`kv.getVersioned`, even on failure. Unknown names appear as `other`.

Request timing starts when the launcher takes ownership after admission.
Client latency also includes time before Node dispatches the HTTP request,
such as transport and event-loop scheduling. When investigating a slow burst,
compare client timings with event-loop utilization and delay. A low count
of owned requests can coincide with a busy event loop.

NODE-01 qualifies finite HTTP applications. Generated output, incoming body
forwarding/transforms, S3 body bindings, and blob-specific production qualification
remain separate launcher extensions. Unsupported launcher options fail closed.
The HTTP host preserves existing opaque responses without implicit text decoding.
No event transport, TLS termination, automatic environment loading, hot reload,
or durable KV backend is added by this launcher.

## Fixed admission partitions

Both Node targets accept optional host-owned admission partitions. Reserve
capacity for foreground and worker routes without changing the application:

```js
const launcher = createNodeLauncher({
  target: 'native', buildDir: '/srv/app/dist',
  maxConcurrentRequests: 8,
  admission: {
    partitions: { foreground: 6, worker: 2 },
    defaultPartition: 'foreground',
    routes: [{ partition: 'worker', pathPrefix: '/worker' }],
  },
});
```

Each partition reserves a fixed number of request owners. Limits must sum to
`maxConcurrentRequests`; the global ceiling still applies. There is no borrowing
or admission queue. A full partition returns 503 before reading the request body
or invoking application/provider work, even when another partition has room.
Without `admission`, the existing shared pool and observation shape remain.

Rules match the canonical URL pathname used by the request adapter, excluding
the query string. A prefix matches itself and descendants at a slash boundary:
`/worker` matches `/worker/jobs`, but not `/workers`. The longest matching prefix
wins. An optional `method` restricts a rule to that exact uppercase method and
wins a tie against a rule for all methods. Unmatched requests use
`defaultPartition`. Headers and query parameters do not select a partition.
The reserved GET/HEAD readiness endpoint bypasses application admission and
still reports initialization, not free capacity. Invalid request URLs return 400.

Configuration is copied and frozen at launcher creation. It accepts 1–32 named
partitions, each with a positive integer limit, and at most 128 rules. Names
match `[a-z][a-z0-9-]{0,31}`. Prefixes are canonical absolute URL paths of at most
256 characters, with no query, fragment or trailing slash except `/`. Explicit
methods contain 1–32 uppercase letters. Unknown partitions, duplicate
method/prefix rules, accessor properties and sparse rule arrays fail validation.

Outstanding effects and cleanup keep their original partition's slot after
HTTP completion, cancellation, forced close and restart. Late registration
reestablishes ownership in that same partition. Settlement releases the slot;
restarting does not transfer or forgive retained work.

`status().observation.partitions` exposes a frozen entry per configured name:
`maxConcurrentRequests`, `ownedRequests`, `availableRequests`,
`peakOwnedRequests`, `requestsStarted`, `admissionRejected`,
`oldestOwnedRequestAgeMs`, and effect/cleanup counters with
`oldestPendingAgeMs`. Available capacity accounts for the global ceiling and
is a snapshot, not an admission reservation. Request observation records and
capacity rejections carry the configured `partition` name; unclassified drain
and invalid-request records do not. No request URL or payload enters these records.

Partitions isolate request-owner capacity. Connections, socket queues, process
memory and synchronous CPU remain shared. A connection flood or blocking handler
can still delay every partition. Route assignment is not authorization; enforce
worker access through the application's existing authentication and ingress
policy. Tune `maxConnections` and process limits separately.

## Production observation and cleanup ownership

The launcher accepts an optional `onObservation(record)` host callback and
`maxObservationsPerRequest` (0–4096, default 64). Records use
`pulse.node-observation.v1`. A request-completed summary carries a launcher-local
request ID, host generation, target, status (null when headers were never sent),
terminal outcome, monotonic elapsed time, phase durations, and effect/cleanup
counters. Request IDs and generations correlate late work without accepting an
inbound identifier. Records omit URLs, headers, bodies, store keys, namespace and
binding names, credentials, application values and exception text.

```js
const launcher = createNodeLauncher({
  target: 'native', buildDir: '/srv/app/dist',
  maxObservationsPerRequest: 0, // summaries only; accounting remains enabled
  onObservation(record) {
    if (record.type === 'request-completed') {
      metrics.recordDuration(record.durationMs);
      metrics.recordPendingCleanup(record.cleanup.pending);
    }
  },
});
```

`metrics` above is the deployment owner's bounded, nonblocking metrics sink.
Callbacks are trusted host code and must return quickly. Exceptions are isolated
and counted. A returned promise is never awaited by request execution; while one
observer promise is outstanding, subsequent records are dropped. There is no
observer queue. The launcher cannot preempt blocking synchronous callback code.

Effect/cleanup start and settlement records are capped per request; the cap
includes late work. A zero cap selects summaries only. Summaries, admission
rejections and drain results are outside that per-request cap but obey the same
single-outstanding-observer rule. `status().observation.observationsDropped`
counts suppressed records, and `observerErrors` counts callback failures. Status
accounting works even when no observer is installed or delivery is dropped.

`status().observation` contains fixed-size lifetime counters, active owner count,
peak ownership, pending/settled/failed effects and cleanup, late settlements,
request cancellation/deadlines, admission rejections, forced drains and uncertain
writes. Counters persist across `start()` generations. A conditional mutation
cancelled after dispatch increments `unknownWrites`; this means it may have
committed, never that it rolled back. Cancellation does not count as provider
settlement. A fulfilled conditional result can still represent a failed or
unknown business operation; effect failure counters describe thrown/rejected
provider work, not all business failures.

Status also reports monotonic ages in milliseconds, sampled together when
`status()` is called. `null` means that category has no outstanding work; zero
is a valid age for newly started work.

| Field under `status().observation` | Age starts at |
| --- | --- |
| `oldestOwnedRequestAgeMs` | Original admission of the oldest request still owning a capacity slot |
| `effects.oldestPendingAgeMs` | Start of the oldest tracked effect that has not settled |
| `cleanup.oldestPendingAgeMs` | Start of the oldest tracked cleanup operation that has not settled |

Ages continue after cancellation, HTTP completion, forced drain and launcher
restart until the corresponding ownership settles. Late cleanup can reestablish
an older request's ownership; its request age still uses original admission,
while its cleanup age starts when that cleanup begins. Settling the oldest work
can decrease the reported age to that of the next pending operation. These are
live point-in-time values, not accumulated durations, deadlines or a health
verdict. They work without an observer and when observation records are dropped.

Tracking retains one timestamp per live owner/operation, with no timers,
completed-work history or request payloads. Admission and settlement perform
constant work for age bookkeeping. A status snapshot examines live request owners
and reads the earliest pending effect/cleanup; it does not scan completed work.
Request-completed observation records keep their existing counter shape.

Phase durations cover body admission, execution through response construction,
and response delivery. Execution includes provider waits and cleanup performed
on that path. Effect duration is the sum of observed provider-operation elapsed
times, including overlapping operations and nested realization work; it is not
exclusive CPU time or a value to subtract from total duration. These summaries
do not export the runtime's existing detailed traces or change their retention.

HTTP Native adapter disposal and abandoned-body cancellation remain asynchronous.
Started cleanup is tracked through settlement, including failures and bodies
arriving after cancellation. Native delivery tickets are still invalidated before
cleanup. An execution failure retains priority over a cleanup failure. Existing
JavaScript adapter disposal remains awaited; the observer does not alter that
contract. Response completion is not a declaration that cleanup has finished.

A request with outstanding provider work or cleanup continues to consume one
`maxConcurrentRequests` slot after its HTTP handler ends. New application requests
receive 503 when these owners exhaust global or selected-partition capacity. Readiness still reports host
initialization, not capacity or dependency health. `close()` waits for handlers
and tracked work until `shutdownTimeoutMs`; its result includes `pendingEffects`
and `pendingCleanup` at that instant, and a `drain-completed` record additionally
reports outstanding owners. Forced close revokes request authority and destroys
sockets, but never reports unsettled work as completed. Late settlement updates
live status under the original generation and releases its capacity slot.
Restarting the launcher does not erase these owners. A permanently uncooperative
provider requires the deployment owner's process recovery policy.

The public integration covers Node Native and Node JavaScript. The observer seam
in the managed host/runtime is internal; it grants no application capability or
lifecycle callback authority. Fastly's generated Native driver has separate
resource/lifecycle machinery and does not inherit this Node observation API.

## Deployment-owner boundary

After Pulse produces and validates the candidate, the deployment owner remains
responsible for:

- selecting the Node process/container host;
- installing the candidate's exact dependencies;
- wiring signals, readiness probes, TLS/proxy ingress, credentials, and resource bindings;
- enforcing operating-system and network policy;
- retaining build and deployment provenance;
- deciding activation and rollback.

Those decisions do not grant application handlers ambient `process.env`,
filesystem, socket, or provider-object authority. Handler access remains
through `ctx` and configured bindings.

See [Project lifecycle](./project-lifecycle.md), [Managed handler TypeScript and
JavaScript](../reference/handler-authoring.md), [Provider and target
compatibility](../reference/compatibility-matrix.md), [Contracts and
providers](../concepts/contracts-and-providers.md), and [Release
acceptance](../maintainers/release-acceptance.md).

### Trusted package runtime operations

A build using `package.invoke` needs explicit `packageBindings` on its launcher.
Each grant names the package, contract, artifact, allowed operations, secret
reference, key ID/version, trust domain and trusted HTTPS origin. The launcher
captures original HTTP fields/target and at most 64 KiB of exact body bytes;
it closes captures with the request. Development bindings and secret values
are not imported into the launcher. See the [versioned runtime binding contract](../contributing/package-lowerer-contract.md#trusted-package-runtime-bindings)
for the exact record, supported targets, bounds and outbound integration.
