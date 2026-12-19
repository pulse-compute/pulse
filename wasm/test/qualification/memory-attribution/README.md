# Native memory attribution

Evidence-only investigation of the current constructor-first production launcher.
No product/runtime code or operating policy changes. No named Entry Point covers
this provider measurement; ordinary root/wasm instructions apply. Owners are this
qualification harness, analysis and test-registry entries. The prior
[setup findings](../native-setup/FINDINGS.md) identify the unresolved signal.

## Run

Requires Linux `/proc/self/smaps`, glibc, a C compiler, Node distribution headers,
the pinned workspace dependencies and built facades. The diagnostic N-API addon
is compiled into the fresh output directory; it is never a production binding.
For npm-distributed Node, pass `--node-include=/path/to/include/node` using that
distribution's headers. Otherwise headers are resolved beside the Node binary.

```sh
node wasm/test/qualification/memory-attribution/assert-analysis.cjs
node wasm/test/qualification/memory-attribution/run.cjs /absolute/fresh/smoke --quick
node wasm/test/qualification/memory-attribution/analyze.cjs /absolute/fresh/smoke
node wasm/test/qualification/memory-attribution/run.cjs /absolute/fresh/full
node wasm/test/qualification/memory-attribution/analyze.cjs /absolute/fresh/full
node wasm/test/qualification/memory-attribution/run.cjs /absolute/fresh/reclaim --reclaim
```

Existing directories are rejected. Incremental running/failed/passed reports
identify source revision, diff, harness hashes and exact build. The parent has a
ten-minute deadline, each child RPC 30 seconds and HTTP requests 15 seconds.
Disconnect ends the child. Raw snapshots and allocation profiles remain local:
they can contain synthetic credentials. Publish only reviewed aggregate reports
and hashes. `passed` means measurements/assertions completed, not leak-free or a
proven capacity ceiling. Quick mode validates machinery, not steady-state memory.

`memory-attribution-analysis` is registered in the unit profile. The full
`node-memory-attribution` task is external evidence and must be selected
explicitly on a machine with the Linux/glibc prerequisites.

## Controls and phases

All children use one exact composed Native build: RS256, HMAC, trusted time,
schema decoding and fixed-key conditional KV create/read/delete. Eight serial
client lanes avoid conflicting writes. The real public HTTP launcher is used
without source substitution or an observation callback. Clients and compiler
remain in the parent. Every child warms 256 requests; active lanes then execute
18 rounds of 512 requests at a minimum ten-second cadence. Idle receives no
measured requests. Quiet samples force two GCs with event-loop turns, require
zero handlers/owners/effects/cleanup, and require a stable resource inventory.

| Child | Instrumentation |
| --- | --- |
| `plain` | Process/V8 metrics, glibc totals and grouped Linux mappings only |
| `heap` | Same, plus baseline/final/post-idle/post-close heap snapshots |
| `sampled` | Same, plus Inspector allocation sampling at 16384-byte interval; collected objects excluded |
| `idle` | Warmed idle control with the same heap snapshot phases |

After work: take the final quiet sample, stop sampling or take a final heap
snapshot, wait 15 seconds, sample again, close the launcher, then sample before
and after one diagnostic `malloc_trim(0)`. The launcher object/build remains
reachable after close. Trim is a final causal probe, never a production change
or suggested recovery policy. Heap snapshots can themselves force GC and raise
native allocator high-water memory; pre/post-snapshot samples are distinct.
Children share the machine; these runs make no CPU/latency comparison claim.

`--reclaim` is a separate single-child causal probe: 9,216 measured requests in
512-request bursts without the ten-second cadence, followed by the same idle and
close phases. It takes no heap snapshots and uses no allocation profiler. After
ordinary GC/close, it requests V8's diagnostic major `last-resort` collection,
samples, then trims glibc and samples again. The runtime must read the flavor
option. This is neither production GC policy nor an exact reproduction of the
paced campaign. Source/build identities distinguish both runs. The collector
clears legacy RegExp statics after parsing maps, preventing its final sliced
line from retaining the full `/proc` text. The original run before this collector
correction remains separate evidence.

Reference semantics: [Node V8 snapshots](https://nodejs.org/download/release/v24.18.0/docs/api/v8.html#v8writeheapsnapshotfilenameoptions),
[V8 diagnostic GC options](https://chromium.googlesource.com/v8/v8/+/refs/heads/main/src/extensions/gc-extension.cc),
[malloc_info](https://man7.org/linux/man-pages/man3/malloc_info.3.html), and
[malloc_trim](https://man7.org/linux/man-pages/man3/malloc_trim.3.html).

`allocator.c` reads glibc `malloc_info` global arena/system/free-bin totals and
exposes trim only to the diagnostic child. Arena bytes are not RSS; free-bin
totals omit some allocator caches, and trim cannot prove all remaining memory
is live. `/proc/self/smaps` supplies RSS/PSS/private-dirty bytes grouped by mapping
kind without addresses or paths. Anonymous writable mappings do not identify a
specific allocator or subsystem. V8 space/code statistics and native allocator
statistics overlap and must not be summed as independent memory ownership.

## Retainer and allocation analysis

`analyze.cjs` compares stable heap node IDs and shallow sizes, then finds one
shortest root path through non-weak snapshot edges for new surviving nodes.
It is not a dominator calculation, retained-size measurement or complete GC
ephemeron model. A path is evidence of snapshot reachability, not sole ownership
or a leak. New-node bytes differ from net growth because old nodes can disappear
or resize. Baseline/final/post-idle/post-close comparisons reveal persistence.

Reports omit string payloads, property names and function names; only type labels,
an allowlist of built-in/engine labels, and aggregate allocation source locations
are exported. Allocation sampling estimates surviving JavaScript allocations,
not total churn, native malloc/Wasm allocations, or exact allocation counts.
Instrumentation has its own allocations; the separate `plain` lane bounds that
interpretation. Synthetic graph tests cover node identity, shallow deltas,
weak-edge exclusion and payload redaction.
