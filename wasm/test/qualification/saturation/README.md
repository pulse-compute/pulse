# Node saturation and retention investigation

This is an evidence-only resiliency investigation of the public production
launcher on `latest`. It changes no admission, cancellation, cleanup, storage,
release, or deployment policy. No named Entry Point covers the combined provider
measurement; the ordinary root/wasm instructions apply, with the qualification
fixtures and test registry as the additional owners.

The production codec follow-up and its separate evidence are in
[Production build-owned schema codecs](SCHEMA-CODECS.md). The original codec
override below is a historical comparison for the pre-optimization product.
On current production code it redundantly generates a second codec set; use
plain `--composed` to measure the implemented path.

## Reproduction

Use the lockfile-pinned dependencies and built workspace package facades. The
server imports `@pulse-compute/provider-node/server`; it does not replace the
production HTTP admission loop. These are source-workspace checks, not installed
package or hosted-provider qualification.

```sh
node wasm/scripts/run-wasm-tests.cjs --task node-saturation-smoke --no-report
node wasm/test/qualification/saturation/run.cjs /absolute/fresh/basic
node wasm/test/qualification/saturation/heaps.cjs /absolute/fresh/basic
node wasm/test/qualification/saturation/run.cjs /absolute/fresh/composed --composed
node wasm/test/qualification/saturation/heaps.cjs /absolute/fresh/composed
node wasm/test/qualification/saturation/run.cjs /absolute/fresh/engine-control --composed --baseline-engine
node wasm/test/qualification/saturation/heaps.cjs /absolute/fresh/engine-control
node wasm/test/qualification/saturation/run.cjs /absolute/fresh/codec-control --composed --reuse-codecs
node wasm/test/qualification/saturation/heaps.cjs /absolute/fresh/codec-control
```

The complete basic lane is also registered as `node-saturation-retention`, and
the composed lane as `node-composed-retention`. `--baseline-engine` adds
`--no-opt --liftoff-only` to the measured child only; it is an attribution control,
not a proposed production setting. Separate composed runs generate fresh fixture
RSA keys: they have the same key size and workload, but different artifact hashes.
`--reuse-codecs` is a separate, explicitly experimental child-only substitution:
it adds one generated immutable codec object to the loaded Native build before
the launcher captures it. The real launcher then passes that object through its
existing internal execution options. The number of build-owned codec objects
must remain one. It introduces no public option or production patch, does not
reuse guest instances or request state, and does not create a global cache.
Its outcomes are hypotheses for a separately qualified implementation, not
claims about the unmodified product.
Each run refuses an existing output directory and keeps a running/failed/passed
report, source identity, harness hashes, build reports, and incremental samples.
`passed` means scenario assertions and sampling completed. It does **not** mean
heap retention is acceptable, explained, bounded indefinitely, or leak-free.
The controller has a ten-minute deadline; individual HTTP and IPC operations
have five- and thirty-second deadlines. The quick task is a regression smoke,
not the extended memory comparison. Raw heap snapshots contain synthetic fixture
credentials and are local analysis inputs; publish only reviewed aggregate
censuses. No real credentials or external services are used.

## Saturation and recovery

Both Native and JavaScript execute these cases:

- Eight incomplete request bodies occupy an eight-owner pool. Four immediate
  waves of 32 retries mix healthy reads and oversized writes. Every response
  must be the fixed 503 response; no additional application invocation or effect
  may start. Peak ownership stays at eight. Readiness is checked separately.
- Cancel one request, measure owner release, and execute 32 healthy requests
  while the other seven remain held. This proves bounded progress in the
  exercised case, not fairness under arbitrary arrival patterns.
- Cancel the rest, drain, restart, and verify a fresh generation works.
- Inject a deliberately uncooperative host fetch for eight real requests.
  Forced drain and restart must retain all unsettled owners. Resolve transport
  with bodies whose cancellation is also delayed: capacity remains charged
  until body cleanup settles. Then healthy work must recover.
- In a separate host with a 250 ms budget, eight held bodies must return 504,
  release ownership, and permit subsequent healthy work.

The transport fault is test-owned; execution, accounting, response delivery,
admission, cancellation and restart are product code. This does not assert a
real remote provider's cancellation behavior. Timing is loopback observation,
not a latency SLO, fairness bound, capacity estimate, or benchmark.

## Retention method

Each server runs in a fresh process without the compiler, client request rows,
or an observation event history. The observer only increments a number. Four
serial client lanes repeatedly insert, read, and delete four fixed keys with
fixed values. Every request must report successful deletion; repeating the
insert also proves the preceding value is absent. Namespace, route, payload,
and key cardinality remain fixed. Workload records cannot accumulate.

After a common 256-request warmup, 18 ten-second rounds offer 512 requests each:
9,216 measured requests per active lane. Native observer-on/off and a warmed
idle control run in separate children. The basic run then compares JavaScript
observer-on/off. The composed run uses the existing generic STAB-03 RS256/HMAC,
trusted-time and schema admission path before the same four KV cycles, on Native.
It includes both observer modes and an identically warmed idle control.

Each quiet point requires zero active/owned requests, effects and cleanup, lets
socket callbacks run, records pre-GC memory, forces GC twice, then records heap,
RSS, external/array-buffer bytes, heap spaces, CPU, resource types and production
counters. Resource types must match the lane's warm baseline. The first Native
heap snapshot precedes the baseline sample; final snapshots follow the last
sample. Snapshots themselves perturb the engine, and controls share the host:
do not use their request timings as an isolated performance benchmark.

`heaps.cjs` computes node counts and shallow-byte changes by V8 category and
constructor. It does not compute dominators or prove a retaining path. Heap-used
samples, snapshot shallow bytes, external memory and RSS measure different
things. A zero counter or flat finite run is not a leak-free guarantee, and
allocator high-water retention is not necessarily reachable application state.

The historical mixed campaign's 13.47 to 16.87 MB quiet-heap increase is the
motivation, not a directly comparable baseline: its workload, harness, allocation
history and source identity differ. Preserve that result. Record findings and
remaining attribution gaps rather than silently relabeling it as a pass.
