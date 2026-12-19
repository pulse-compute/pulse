# Saturation and retention findings

2026-11-28. Product baseline: Pulse `latest` at
`35ec87eb8c3d556bb9186077c0125505d8f6a0cd`, tree
`a0b92159627143c91e2d2c3625b9d30b92040dd9`. Product files are unchanged.
The [method](README.md), [summary](evidence/summary.json), compressed original
reports, heap censuses and exact tested harness sources retain each comparison.
These are local source-workspace observations on Node 24.18.0, not installed,
Fastly, remote-storage, or deployment qualification.

The production implementation of the codec follow-up is recorded separately in
[Production build-owned schema codecs](SCHEMA-CODECS.md); the baseline findings
and comparisons below remain historical evidence.

## Findings that change the next work

| Area | Evidence | Consequence |
| --- | --- | --- |
| Admission is bounded at the tested boundary | Both targets reached all eight owners. Each rejected 128 immediate retries with 503 and a 19-byte body, with no additional application invocation/effect. | The earlier below-capacity campaign is no longer the only admission evidence. This is not an unlimited retry-storm or connection-flood qualification. |
| Shared-pool starvation is real | Healthy reads also received 503 at eight occupied slots; readiness stayed 200. After cancelling one owner, 32 healthy requests completed with seven slots still held. | There is no route priority or reserved healthy/worker capacity. Keep initialization readiness distinct from capacity/dependency health; admission partitioning needs an explicit workload policy. |
| Cancellation releases cooperative work | Owner release measured 3.13 ms Native / 2.36 ms JavaScript in the loopback probe. Eight separately held requests per target hit the 250 ms budget, returned 504 and released capacity. | Supported cancellation paths recover in this finite test. These timings are observations, not a new guarantee. |
| Unsettled cleanup can exhaust availability across restart | Eight uncooperative fetches survived forced drain as charged owners. Launcher restart still rejected work. Late transport resolution moved ownership into eight delayed body cancellations; only their settlement restored capacity. | Retaining ownership is correct. Restarting the launcher cannot repair permanently uncooperative work. Process recovery remains an operator decision; silently forgetting owners would hide retained work. |
| Zero work counters do not explain memory | Every memory checkpoint had zero active/owned requests and pending effects/cleanup, and equal active-resource counts. Authenticated Native composition still gained 2.25–2.90 MB of sampled quiet heap. | The previous 13.47→16.87 MB observation was worth investigating. Do not treat drained counters or fixed guest memory as a process-memory bound. |
| Native repeats schema-codec construction | `instantiateCanonicalNativeModule` calls `createSchemaCodecs` when none is supplied. Native `loadBuild` does not provide one. `createCanonicalSchemaCodecs` renders source and evaluates `Function(...)` on each call. | Build-owned immutable codec reuse is a concrete optimization candidate. It must retain per-request/guest isolation and validation semantics. |
| Codec reuse reduces, but does not eliminate, the signal | The child-only build-owned-codec experiment reduced sampled growth to about 1.27 MB in both observer modes and reduced late-half growth. Residual code/metadata growth remained. | Qualify codec reuse as its own production change. Do not call it a complete leak fix or infer that all historical growth had this cause. |

## Retention comparisons

Each active lane completed 9,216 fixed-key create/read/delete cycles over about
181 seconds after 256 warmup requests. Four basic lanes and six Native
composed/control lanes bring the measured workload to 92,160 cycles,
excluding warmup and saturation scenarios. Each run has its own artifact and
harness identity; composed runs have fresh same-size RSA keys, so they are not
byte-identical performance A/Bs. Separate children share the machine.

All values below are decimal MB, final minus post-warmup baseline:

| Lane | Observer off heap | Observer on heap | Warm idle heap | Late-half heap, off / on |
| --- | ---: | ---: | ---: | ---: |
| Basic Native KV | -0.053 | -0.015 | +0.059 | +0.205 / +0.223 |
| Basic JavaScript KV | -0.927 | -1.091 | Not run | +0.153 / +0.063 |
| Authenticated Native composition | +2.245 | +2.904 | +0.032 | +0.345 / +0.554 |
| Same composition shape, `--no-opt --liftoff-only` | +2.441 | +2.166 | +0.034 | +0.474 / +0.525 |
| Same composition shape, experimental build-owned codecs | +1.270 | +1.266 | +0.032 | +0.145 / +0.131 |

Disabling optimizing compilation did not remove the growth. The snapshot census
of the ordinary composed lanes shows net growth concentrated in V8 code
(0.56–0.59 MB) and hidden metadata (about 0.16 MB). Closure count did not grow;
ordinary objects changed by one node and -48 shallow bytes. This is evidence
against a large accumulating request-object population in this specimen, not a
retainer-path proof or a general leak-free result.

Two explicit GCs did not make process heap accounting equivalent to a heap
snapshot. In the engine control, taking the final snapshot and sampling again
reduced the apparent delta from 2.17–2.44 MB to about 0.84 MB. In the codec
experiment it reduced about 1.27 MB to about 0.62 MB. Snapshot collection and
engine bookkeeping materially affect the measurement. The original historical
3.40 MB increase cannot be assigned entirely to a leak, JIT, or codecs from these
comparisons alone; the narrower recurring-codec mechanism is demonstrated.

Quiet RSS also rose substantially: about 118–152 MB in the normal composed lanes
and 94–117 MB with experimental codec reuse, while external/array-buffer deltas
were only 16 bytes. RSS is neither guest capacity nor live JavaScript state.
Allocator/code high-water behavior remains a separate capacity concern. No
steady-state RSS ceiling or indefinitely flat slope is established here.

Server CPU for the same request count was 116.9–125.3 s in the normal composed
lanes and 111.7–112.7 s with codec reuse. This exploratory observation supports
investigating avoided generation work; different keys, engine history and shared
machine load prevent claiming a production throughput improvement.

## Concrete follow-up order

1. Implement immutable codecs once per trusted Native build. Qualify concurrent
   valid/invalid schema requests, cancellation, restart, different build/schema
   identities and fresh request state. Keep it build-scoped, not a global cache.
2. Add bounded oldest-unsettled-owner/effect/cleanup age to production status.
   Current counters distinguish ownership from HTTP completion but do not show
   how long retained capacity has been stuck; observation records may be dropped.
3. Profile repeated Native Wasm validation, module construction and ABI inspection
   against immutable-build reuse. Keep guest instances and authority separate.
   Measure CPU and RSS before proposing an optimization or process-memory budget.
4. Choose admission isolation only from an explicit workload requirement: the
   current single pool cannot reserve foreground, worker, or healthy-read capacity.
   This investigation does not silently change readiness or fairness policy.

## Validation and limits

The basic, composed, engine-control and codec-control reports all completed their
assertions; `passed` is not a memory-health verdict. The final registered smoke,
existing `node-launcher` regression and `maintainer:check` passed. The first two
launcher attempts failed on missing worktree setup (json-as, then built package
facades); their logs remain beside the successful retry. No product limit, test
assertion or safety condition was weakened to obtain that result.

The tested local harness revisions and exact source hashes are preserved in each
report. Compressed harness archives make those revisions inspectable even though
publication creates a new commit on the matching upstream `latest` tree. Raw
synthetic heap snapshots remain local; their hashes and reviewed shallow-size
censuses are retained. No real credentials, application-specific evidence,
deployment, release promotion, or production configuration change is included.
