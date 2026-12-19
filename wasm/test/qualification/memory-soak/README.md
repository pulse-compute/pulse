# Normal-GC Native memory soak

Evidence-only follow-up to [memory attribution](../memory-attribution/FINDINGS.md).
The completed campaign and remaining gaps are in [findings](FINDINGS.md).
No named Entry Point covers this provider measurement; ordinary root/wasm
instructions apply. Owners are the qualification harness and test registry.
Production code and operating policy are unchanged.

## Run

Requires the pinned workspace dependencies and built facades. The driver builds
one generic composed Native application, then starts two independent public Node
HTTP launchers. Compilation and load generation stay outside measured children.

```sh
node wasm/test/qualification/memory-soak/run.cjs /absolute/fresh/smoke --quick --rss-mib=512
node wasm/test/qualification/memory-soak/run.cjs /absolute/fresh/full --rss-mib=512
```

An explicit RSS budget is required. The registered external task
`node-normal-gc-soak` selects a provisional 512 MiB threshold; this is an
experiment parameter, not a support guarantee or container limit. The child
samples RSS every second and at phase boundaries, and checks the OS process
high-water RSS as well. A breach records a failure and terminates both children.
The largest sampling gap is recorded. This is observation and termination, not
an OS-enforced allocation cap. The parent/compiler budget is outside scope.

Both children warm 256 requests. At concurrency eight, each active round sends
512 requests through RS256 verification, HMAC authentication, trusted time,
schema decoding and fixed-key conditional KV create/read/delete. Routes and
keys are bounded; variable-cardinality caches and accumulating data are not
covered. All responses must be HTTP 200 with the expected deleted result.

| Lane | Thirty-minute schedule | Measured requests |
| --- | --- | ---: |
| Sustained | 180 active rounds | 92,160 |
| Alternating | Three five-minute active / five-minute quiet cycles | 46,080 |

Rounds start at a minimum ten-second cadence. Work exceeding that duration
extends the run and is recorded as overrun. These are closed-loop batches with
quiet measurement boundaries, not continuous offered arrivals or a latency SLO.
The two children share the machine. Each lane then idles for 60 seconds, closes
gracefully and records a final point. Total deadline is 40 minutes. Quick mode
uses six one-second rounds and only validates the machinery.

Children clear inherited Node options and expose no GC hook. There are no heap
snapshots, allocation profiles, diagnostic collections, allocator trims or source
substitutions. The GC observer accumulates only normal GC event counts and
durations. Process/V8 memory, CPU, code statistics, active resources, launcher
ownership counters and per-batch latency summaries are recorded. Heap-used values
include objects awaiting normal collection; they are not retained-size evidence.

Every quiet boundary requires zero active handlers, request owners, pending
effects and pending cleanup, with the warmed active-resource inventory unchanged.
Resource inventories may be resampled ten times at 50 ms intervals to allow
transient callbacks (including the GC observer's Immediate) to drain. Every
sample still enforces zero Pulse ownership and the RSS budget. All differing
inventories are retained, and persistent drift fails; no resource type is ignored.
Completion checks enforce all rounds, phases, request counts, minimum elapsed
time, no failed/rejected requests, the budget and graceful close. Contract tests
run through the existing `memory-attribution-analysis` unit task.

Existing output directories are rejected. `report.json` is atomically updated
after every round with source revision, working diff, harness/build hashes and
running/failed/passed status. Keep interrupted or failed attempts; partial
coverage is not a pass. The generated consumer contains ephemeral synthetic
credentials: publish reviewed aggregate reports and hashes only. A successful
run establishes this workload's observed envelope for this duration and machine;
it does not prove an indefinite memory bound or characterize other providers.
