# Normal-GC memory envelope

The completed 30-minute campaign stayed below the user-selected **512 MiB
process RSS observation budget**. Both public Native Node launchers completed
their scheduled work and closed gracefully. This is finite, source-workspace
evidence for one bounded-cardinality workload, not an indefinite memory bound,
an OS-enforced capacity test or a provider-wide support promise.

## Completed campaign

Node 24.18.0, V8 13.6.233.17-node.50, Linux x86_64. Production baseline is
`latest` at `7e6a94a2f0c4b3912b29d76e07b56f9a212b9e2e`. Measured source is
`e50c57cc636b5b635fdba0643ccd99988668f4c4`, tree
`c88a9005f52d05c124ef6ee653d03a268135f2ef`, with an empty tracked diff.
Final findings/evidence additions do not change the measured harness or runtime.
The single shared Native build was 109,906 bytes; exact build, application and
harness hashes are in [the evidence index](evidence/summary.json).

| Measurement | Sustained batches | Alternating load/quiet |
| --- | ---: | ---: |
| Measured requests | 92,160 | 46,080 |
| Scheduled workload elapsed | 1,804.59 s | 1,804.72 s |
| Warmed RSS | 125.27 MiB | 141.43 MiB |
| OS high-water RSS | **235.71 MiB** | **212.42 MiB** |
| Headroom below 512 MiB | 276.29 MiB | 299.58 MiB |
| Last workload boundary RSS | 221.88 MiB | 142.06 MiB |
| After 60 seconds additional idle | 221.75 MiB | 142.06 MiB |
| After graceful close | 222.24 MiB | 142.47 MiB |

There were **138,240 measured requests**, plus 512 warmup requests. All returned
the expected HTTP 200/deleted response. Started/completed totals matched exactly;
request failures and admission rejections were zero. Every measured boundary had
zero active handlers, request owners, pending effects and pending cleanup.
Resource inventories matched the warmed baseline; the successful campaign needed
no settlement retries. Both closes reported no forced termination or aborted work.

Each child supplied 2,046 RSS samples, with maximum sampling gaps of 1.063 and
1.047 seconds. The OS high-water measurement complements the periodic samples.
No heap snapshots, allocation sampling, exposed GC, diagnostic collections or
allocator trims were used. The GC observer recorded 10,850 and 10,717 events;
these are event counts, not necessarily distinct complete collection cycles.

![RSS boundaries and per-batch latency across the completed campaign](evidence/timeline.svg)

## Recovery varied across quiet phases

The alternating lane ran three five-minute active / five-minute quiet cycles.
Values below are boundary samples, not phase-specific OS peaks.

| Cycle | End of active phase RSS | End of quiet phase RSS | GC events during quiet |
| --- | ---: | ---: | ---: |
| 1 | 190.57 MiB | 81.13 MiB | 4 |
| 2 | 136.42 MiB | 129.17 MiB | 0 |
| 3 | 142.68 MiB | 142.06 MiB | 0 |

The first quiet interval repeated the large natural RSS drop seen in the
incomplete attempt. The later intervals did not. Idle time therefore cannot be
treated as a deterministic reclamation mechanism. The sustained lane did not
return to its warmed RSS after the final minute of idle or close. Its final
ten-minute boundary envelope was 217.07–229.36 MiB, ending 1.85 MiB above its
twenty-minute sample. This is observed headroom, not proof of a permanent plateau.
Heap-used samples include objects awaiting normal collection and cannot establish
live retained size. Code/metadata statistics grew by approximately 1.6 MB in both
children, but this does not attribute the remaining resident pages.

## Latency remains a separate question

Median **per-batch p95** was 51.77 ms sustained and 54.49 ms alternating; these are
not global request percentiles. Maximum batch p95 was 247.67 and 239.66 ms, and
the largest individual response times were 358.39 and 369.66 ms. Both lanes had
their largest batch p95 in round four. The longest batches took 8.15 and 8.18
seconds; none overran the ten-second cadence.

The alternating lane's first batch after its first quiet interval had 111.67 ms
p95, compared with 81.49 ms in the concurrent sustained lane. After the second
quiet interval those values were 60.70 and 51.67 ms. The incomplete attempt also
had a first-restart spike (191.80 ms). Resumption after substantial reclamation
is a useful attribution target, but this shared-machine experiment does not
isolate GC, compilation, crypto or scheduler costs. The largest completed-run
outliers were early and affected both processes; do not label every tail event
an idle-recovery regression or derive a production SLO from these batches.

## Attempts and harness correction

Three smoke runs passed. The first full attempt stopped around 16 minutes 40
seconds after 81,920 measured responses: one resource sample contained an extra
`Immediate`, despite zero Pulse ownership. The process was terminated by the
harness, so that attempt is incomplete and is **not** combined with the retry
to claim continuous coverage. Its original report, log and source archive remain
in `evidence/`.

Inspection of this Node version's embedded `internal/perf/observe` source shows
the GC observer delivers records with `setImmediate`. That makes a measurement
callback a plausible source of the transient handle; it does not retrospectively
identify the stopped process's specific Immediate. The harness now allows ten
50 ms resamples for exact resource-inventory recovery. Every resample still
requires zero Pulse ownership and a valid RSS budget. Nothing is filtered out;
all differing inventories are retained. Unit tests require transient recovery
and reject persistent Immediate/socket drift. The completed retry required none.

A separate negative test with a deliberately too-small 64 MiB budget exited 1,
recorded both child breaches at startup and killed them before measured requests.
This verifies the harness failure path, not an application capacity minimum.
One test-runner invocation used unsupported `--report-file` and was rejected
before executing tests; the corrected `--report` run passed both selected tasks.
Both invocation logs are preserved. No failed product assertion was waived.

## Remaining hardening work

- Repeat the relevant workload under an actual deployment memory limit and Node
  configuration. This machine exposed no enforceable cgroup limit to the harness;
  it had roughly 10 GB host memory and no swap. A 512 MiB observation threshold
  does not reproduce memory pressure or OOM behavior.
- Isolate post-idle latency with controlled repeated cycles and an independent
  load generator before choosing a cache, warmup or compilation optimization.
- Qualify variable-cardinality inputs and accumulating data separately. This
  specimen deliberately uses fixed keys and deletes each value.

No production runtime or GC policy changed. See [method and reproduction](README.md).
Local contract/registry, maintainer, documentation and scope results are recorded
with the evidence. Broader CI remains a separate exact-head checkpoint.
