# Post-idle latency attribution

Evidence-only follow-up to the normal-GC memory soak. No named Entry Point
covers this combined provider experiment; ordinary root/wasm instructions apply.
Owners are this qualification harness and the test registry. Production code,
GC policy and the deferred cgroup branch are unchanged.

See [findings and follow-up targets](FINDINGS.md) for the completed campaign.

## Run and method

Requires pinned workspace dependencies and built facades:

```sh
node wasm/test/qualification/idle-latency/run.cjs /absolute/fresh/smoke --quick
node wasm/test/qualification/idle-latency/run.cjs /absolute/fresh/full
```

`node-idle-latency` is an explicitly selected external task. Contract tests run
in the existing `memory-attribution-analysis` unit task. Output directories must
be fresh. Reports checkpoint each window and preserve failed attempts. The full
campaign has a twenty-minute deadline, RPCs thirty seconds and HTTP requests
fifteen seconds. A launched or partial run is not completed evidence.

Four fresh servers run sequentially: plain concurrency 1, instrumented
concurrency 1, instrumented concurrency 8, plain concurrency 8. Each uses the
same Native build, generated keys and authentication fixture. Each warms 2,048
requests at concurrency eight, then measures three warm baselines, a five-second
quiet control and a 180-second quiet interval. The interval is intentionally
long enough to observe the earlier roughly 100-second reclamation, without
forcing GC or assuming reclamation will occur. This does not reproduce the prior
five-minute cadence exactly. There is one long-idle observation per mode and
concurrency; these are attribution specimens, not statistical capacity claims.

Each measured phase has three windows: the first wave (one or eight requests),
next seven waves, and a 56-wave tail. Each client lane is serial within a wave
window; fixed keys avoid conflicting writes. Boundaries have an RPC measurement
gap, identical across controls. The long-idle first window is armed *before*
waiting. The first operation after that wait is HTTP, with no intervening
control RPC to warm the server. Quick mode shortens warmup, idle and tail solely
to validate machinery. Every response must be HTTP 200 with the expected body.

Load generation and compilation are outside the measured child. No other server
or assistant build/qualification runs alongside a full trial. Unrelated host
activity is not controlled, and the client still shares the machine. All HTTP
requests use fresh connections; client latency includes local transport and
scheduling. No hosted-provider or installed-package proof is claimed.

## Attribution and limits

All children observe normal GC events, process/V8 statistics and bounded
10-second memory/CPU/code samples during armed windows. They expose no GC hook
and take no heap snapshots, allocation profiles or diagnostic collections.
Window GC records are capped at 1,024; any dropped records fail qualification.
Quiet samples require zero handlers, owners, pending effects and pending cleanup.

Plain trials execute unmodified production code without an observation callback.
Instrumented trials add the public synchronous observation callback and exact-
source-guarded child-only wrappers around primary Wasm module construction,
static ABI inspection, SHA-256 and fresh instance construction. The constructor-
first algorithm and all request state remain intact; no module or instance is
cached. Counts must match requests exactly. Observation errors or dropped events
fail the window. Only safe timing/count/status fields are retained.

The profile records admission/execution/response phases and effect-kind timing
aggregates. Those values overlap: setup is part of execution, and effect elapsed
time can include other requests or nested work. They must not be added as an
exclusive CPU decomposition. GC interval intersections use the same child clock;
overlapping GC entries are unioned to avoid double-counting. Overlap is temporal
association, not proof that GC caused a latency increase. CPU deltas around long
idle include idle bookkeeping. Small first-wave samples are reported individually
rather than advertised as stable p95 estimates.

The plain controls bound interpretation of instrumentation but do not statistically
remove its overhead. Any optimization decision requires consistent attribution
and must preserve fresh instances, authority and mutable-input validation.
Reports include source/diff/harness/runtime/build identities. Generated consumers
contain ephemeral synthetic credentials; publish reviewed aggregate reports and
source hashes, not consumer directories.

## Separate CPU-sampling follow-up

```sh
node wasm/test/qualification/idle-latency/analyze.cjs /absolute/completed/full
node wasm/test/qualification/idle-latency/cpu-run.cjs /absolute/fresh/cpu-smoke --quick
node wasm/test/qualification/idle-latency/cpu-run.cjs /absolute/fresh/cpu
```

`node-idle-cpu` is a separate explicitly selected external task.

The separate CPU probe warms a fresh server, samples 64 warm serial requests,
waits 180 seconds, samples one first request, then samples 64 recovery requests.
It uses the public observer for request spans, with no primary-setup source
wrappers. Inspector is started by a control RPC after idle, before HTTP. This
can perturb the process and is deliberately **not** the uninstrumented idle
comparison. Its purpose is to locate sampled execution stacks within the
remaining time, not establish a latency improvement or precise CPU percentages.

Requested sample interval is 100 microseconds. Profiler and host monotonic clocks
must agree at start; samples are restricted to observed server-request spans.
Exported leaf aggregates contain source locations and counts, omitting arbitrary
function names and arguments. Counts are statistical samples, not exact exclusive
CPU duration. Raw profiles remain local, with hashes in the aggregate report.
The probe has a ten-minute deadline and uses the same request, ownership and
subprocess controls. It requires its own completed report; a main-campaign pass
does not imply a CPU-probe pass.
