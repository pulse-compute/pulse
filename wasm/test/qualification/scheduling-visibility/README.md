# Node scheduling visibility

Follow-up to the post-idle attribution. Production change: retain the two
canonical names `crypto.verifyMacText` and `kv.getVersioned` in the existing
bounded observation allowlist. Unknown kinds remain `other`; no payloads,
authority, admission policy or request execution semantics change.

No named Entry Point covers Node provider observation. Ordinary root/packages/
wasm instructions apply. Node observation implementation, its launcher regression,
the deployment guide and this qualification own the change. Provider protected
paths are declared for review; no provider capability or target boundary changes.

See [completed findings](FINDINGS.md).

## Reproduce

With pinned dependencies and built facades:

```sh
node wasm/test/qualification/scheduling-visibility/run.cjs /absolute/fresh/smoke --quick
node wasm/test/qualification/scheduling-visibility/run.cjs /absolute/fresh/full
```

The explicit external task is `node-scheduling-visibility`. Focused regressions:
`node-launcher`, `memory-attribution-analysis`, `suite-shape`. Output directories
must be fresh. Failed attempts remain separate. Whole-run deadline is ten minutes,
RPC deadline thirty seconds and HTTP idle timeout fifteen seconds. Main reports
checkpoint every window and must finish with passed status and successful exits.

Two fresh servers run sequentially at one and eight client lanes, using one
build and the generic RS256/HMAC/schema/fixed-key KV fixture. Each warms 2,048
requests at eight lanes, then measures three warm controls, five seconds quiet,
and 180 seconds quiet. First-wave, next-seven-wave and 56-wave-tail windows match
the earlier experiment. Quiet windows are armed before waiting; no RPC occurs
between the end of idle and first HTTP. Quick mode validates machinery only.

## What is measured

The diagnostic child wraps Node's HTTP `request` dispatch and forwards the
original call without changing its arguments or result. AsyncLocalStorage carries
only a synthetic integer ID to the public observation callback. Client records
match dispatch records exactly; duplicates, missing completions, clock ordering
errors, failed responses, observation loss, unknown fixture effects and retained
owners fail the run. At most 512 dispatch records are retained per window.

All processes use `process.hrtime.bigint()` on the same host. The client captures
request start, connection, request finish, response headers and response end.
The child records HTTP dispatch and observation callback completion. Owned start
is reconstructed from that completion and public duration; callback overhead
makes it approximate. This is not cross-host distributed tracing.

Per request the report retains client-to-dispatch time, dispatch-to-owned-start,
owned duration, and owned-end-to-client-end. The final value is signed: client
receipt and server cleanup can race. These segments telescope to client latency,
but they are not exclusive CPU costs. Client-to-dispatch includes client-side
preparation/scheduling and transport as well as server scheduling. Request
`finish` means handed to the OS, not server receipt; send-to-dispatch may be
slightly negative because callbacks on separate processes race. No socket-queue
or event-loop share is inferred from a gap alone.

A bounded Node event-loop histogram samples at 10 ms. Reported min/max/mean/p99
are sampled loop delay, including timer resolution, not request percentiles or
an exact stall decomposition. It can miss a short window; zero samples is
reported explicitly. One histogram covers the entire armed window, including
idle and RPC bookkeeping. Event-loop utilization is reported for the whole
window and from first HTTP dispatch through the final snapshot; the latter
excludes the preceding quiet interval but still includes instrumentation/RPC.

This instrumentation changes scheduling and allocation. Comparisons with the
prior plain campaign are descriptive, not a speedup claim. Only one long-idle
specimen exists per concurrency; unrelated shared-host activity is uncontrolled.
No forced GC, heap snapshot or profiler is used. Raw consumers contain synthetic
credentials and stay local. Reviewed reports contain only bounded IDs, counts,
timings, source/build hashes and runtime identity. Memory-cap work stays deferred.
