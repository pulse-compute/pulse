# Native memory attribution findings

Production baseline: `latest` at `fcef16d2acfa074fbe995fe1e1274d190cd4178d`,
tree `e933b837b0588120a9481bd2d60d9881d134607b` (constructor-first validation).
Node 24.18.0, V8 `13.6.233.17-node.50`, Linux/glibc 2.41.
No production code was changed. See [method and reproduction](README.md).

## Result and next decision

This specimen shows reclaimable engine/allocator high-water memory and code
metadata growth, with no accumulating request-owner or Wasm-instance population
observed. It also exposes two measurement effects: snapshot collection changes
RSS substantially, and the mapping collector itself retained a large string.
The evidence does not justify a request-disposal patch or a module cache as a
memory fix. It does not establish an indefinite memory ceiling.

The next operational qualification should be a longer **snapshot-free** soak
against an explicit process RSS budget, using the corrected collector. Include
realistic bursts, quiet intervals, and memory pressure on the deployment's Node
version. The diagnostic reclamation below proves recoverability in this run;
it does not prove that production will reclaim at the necessary time. Do not
add forced GC or allocator trim to the request path on this evidence.

## Paced workload and instrumentation controls

The four-child campaign completed 9,216 measured requests in each active child:
**27,648 measured requests**, excluding 256 warmup requests per child. All use
the same exact build, auth fixture, eight fixed keys and workload. The baseline
uses the current production launcher without source hooks; `plain` still has
the explicitly documented periodic metrics collector. Every quiet point had
zero handlers, owned requests, effects and cleanup, with unchanged resource
inventories. Every child closed gracefully.

Decimal MB, final ordinary-GC quiet sample minus post-warmup baseline:

| Child | Measured duration | Heap delta | Late-half heap delta | RSS delta |
| --- | ---: | ---: | ---: | ---: |
| Plain, no snapshot/profiler | 180.71 s | +1.111 | +0.146 | +50.500 |
| Heap snapshots | 180.82 s | +1.278 | +0.145 | +79.950 |
| Allocation sampler | 180.65 s | +1.116 | +0.150 | +80.577 |
| Warm idle, snapshots | 180.80 s | +0.184 | +0.018 | -2.490 |

External-memory delta was +40 bytes and array-buffer delta zero in every child.
RSS growth was predominantly anonymous writable pages, not executable mappings.
The categories are not an allocator identity: V8, native allocators and other
subsystems can all use anonymous writable mappings. The sample/heap children
must not stand in for the snapshot-free process's RSS or latency.

In the heap child, the final snapshot changed RSS from **244.085 to 181.211 MB**.
After idle/close and further snapshots, glibc trim changed **180.630 to 92.209 MB**.
The idle child's trim released **76.263 MB** despite no measured application
requests. Snapshot activity clearly changes the resident-memory experiment.
These phase differences are causal observations within each child, not additive
decomposition of the original 79.950 MB growth. The baseline already contains
snapshot/warmup effects.

## What the heap actually retained

The heap child's baseline-to-final snapshot net shallow growth was **997,088
bytes**, distinct from the ordinary-GC heap-used delta above:

| Snapshot node category | Net bytes | Net nodes |
| --- | ---: | ---: |
| Code | +514,352 | +1,619 |
| Hidden engine metadata | +171,528 | +793 |
| Strings | +308,928 | +50 |
| Objects | +56 | +3 |
| Closures | 0 | 0 |
| Native nodes | +40 | +1 |

Promise, AbortController, AbortSignal, Socket, WebAssembly.Module,
WebAssembly.Instance and WebAssembly.Memory object counts did not increase.
These are snapshot count deltas in one fixed-cardinality workload, not evidence
that every possible request lifecycle is leak-free.

The largest new string was a **307,112-byte `/proc/self/smaps` read**, identified
by its mapping-header shape without exporting its contents. Its shortest
non-weak root path was:

`GC roots -> Global handles -> NativeContext -> RegExpMatchInfo -> sliced string -> string`

The idle child retained a 123,408-byte map string by the same path. The allocation
sampler independently placed an estimated 490,792 bytes at the collector's
`fs.readFileSync` stack. The final matched line was a slice of the full read,
retained through legacy RegExp statics. The collector now clears that match
and asserts the legacy input is empty after every sample. This repairs the
measurement harness; it is not a Pulse application leak fix.

Code/hidden growth accounts for about 686 KB of the snapshot delta. Representative
root paths run through contexts/closures and engine code objects, not an expanding
collection of live requests. After 15 seconds idle, net snapshot growth fell to
785,991 bytes; after close it was 798,225 bytes. The analysis retains exact type
deltas and representative paths. Paths do not measure dominance or retained size.

The allocation profile estimated **4,190,416 surviving sampled bytes**. The
largest stacks include guest-to-host string conversion, Native crypto entry
points, collector reads and Inspector itself. This statistical estimate differs
from net live-heap growth: it includes new survivors replacing old allocations,
and profiler perturbation. It does not establish that those code paths leak or
identify a safe string-cache optimization.

## Snapshot-free reclamation follow-up

After fixing the collector, a new exact build/fixture completed **9,216 measured
requests** in 53.10 seconds of bursts, followed by 15 seconds idle and close.
It took no snapshots and used no allocation sampler. This is a separate causal
probe, not a paced-run A/B: build keys, machine history, concurrency between
children, and cadence differ. Total completed measured requests across the two
campaigns: **36,864** (smokes and warmup excluded).

| Phase | RSS MB | Live heap MB |
| --- | ---: | ---: |
| Warmed baseline | 140.616 | 13.193 |
| Final workload sample | 161.264 | 14.344 |
| Idle, close and ordinary GC | 162.312 | 13.725 |
| V8 diagnostic major last-resort collection | 104.772 | 13.711 |
| Subsequent glibc trim | 90.112 | 13.714 |

The V8 intervention released **57.541 MB RSS**, with only about **14 KB** change
in live heap. Glibc trim released another **14.660 MB RSS**. This directly supports
reclaimable engine/native resident memory rather than equivalent retained live
JavaScript data. It does not identify every allocator page or promise automatic
reclamation under normal production GC. The stronger V8 collection may clear
engine caches and change compilation history; it is a diagnostic intervention.

## Evidence, attempts and limits

`evidence/summary.json` binds the baseline, attempts, measured sources and checks.
Compressed original reports, reviewed heap/allocation analysis, terminal logs and
the pre-correction harness archive accompany it. Raw snapshots/profiles and the
compiled diagnostic addon stay local. The collector fix does not retroactively
change the first campaign's measurements or labels.

The first smoke stopped before workload because npm-distributed Node headers
needed an explicit path. The second stopped after build due to a missing harness
assert import. The third passed all four lanes and analysis. Both full campaigns
completed. The original scope declaration used the wrong evidence-scope value;
its corrected declaration is retained separately. Documentation validation caught
an uncatalogued harness environment variable; header selection now uses an
explicit harness-only CLI argument, exercised by the final smoke. The earlier
run sources and command inputs remain recorded as executed. No failed product
assertion was waived. Analysis-unit checks exercise identity, weak edges and redaction.

Suite validation also exposed pre-existing profile drift, reproduced against
the baseline registry: the installed-owner assertion omitted S3 list/delete,
and earlier hardening tasks were not assigned to their normal profiles or
explicit investigation exclusions. The suite now runs `stab04-evidence-contract`
in unit and `node-native-setup-smoke`/`node-saturation-smoke` in Native; installed
and long-running evidence remains explicitly selected. No existing regression
was removed or reclassified as optional. The new analysis task runs in unit.

These are local source-workspace Node observations on one composed application,
not installed-package, Fastly or hosted-service qualification. Children share
the host; no new throughput/p95 claim is made. Offline analysis ran during part
of the separate reclamation probe. The main paced campaign did not overlap
another build or qualification. No finite run here proves an indefinite bound,
and normal-GC late-half heap growth remained positive.
