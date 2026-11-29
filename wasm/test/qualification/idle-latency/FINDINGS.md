# Node post-idle latency attribution

The first serial request slowed after idle, but neither primary Wasm setup nor
GC overlap explains the full delay. Burst latency also exposes waiting outside
Pulse's owned-request timing. CPU sampling identifies recurring plan traversal
and redaction work worth isolating next; it does not prove a single cold-path
cause. This change adds experiments and evidence, not a production optimization.

## Observed latency

All times below are client milliseconds, including fresh local TCP connection,
transport and scheduling. Each cell is a single first request or the range of
one eight-request wave, not a stable percentile estimate.

| Trial | Warm 1 | Warm 2 | Warm 3 | After 5 s quiet | After 180 s quiet |
| --- | ---: | ---: | ---: | ---: | ---: |
| Plain, serial | 4.91 | 5.08 | 5.41 | 28.49 | 24.46 |
| Instrumented, serial | 5.55 | 4.19 | 4.35 | 9.80 | 29.42 |
| Plain, eight clients | 7.07–51.48 | 5.25–39.31 | 23.17–139.89 | 18.83–56.05 | 43.20–221.43 |
| Instrumented, eight clients | 8.58–47.94 | 10.24–53.09 | 6.33–34.30 | 28.71–82.49 | 37.93–94.70 |

![Individual first-wave client latencies](evidence/first-wave.svg)

The plain serial request increased from roughly 5 ms warm to 24.46 ms after
180 seconds. The five-second control was slower still. Idle duration is not a
monotonic predictor here. The large third warm plain burst is an explicit
counterexample to attributing every long tail to idle reclamation.

Recovery was not limited to one request: plain serial tail median was 7.89 ms
after long idle; the plain eight-client next-seven-wave median was 130.46 ms,
then 59.85 ms in its tail. Separate processes and instrumentation do not remove
shared-host variability or estimate instrumentation overhead statistically.

## Where the time is visible

The instrumented serial first request after 180 seconds measured 29.42 ms at
the client and 26.94 ms in the server. Server phases were admission 0.73 ms,
execution 24.13 ms and response 2.07 ms. Inside execution, primary module
construction took 0.78 ms, ABI inspection 0.11 ms, hashing 1.89 ms and fresh
instance construction 0.29 ms: 3.07 ms combined. Effect elapsed time totaled
5.33 ms, including JWT verification at 3.46 ms. Request/GC overlap was 1.27 ms.
These are overlapping timing layers, not additive exclusive CPU costs.

A 40.18 ms major collection occurred during that idle interval and ended about
77.56 seconds before the first request. Periodic RSS fell from about 201 MiB
before idle to about 111 MiB late in idle. That collection was not a 40 ms pause
inside the measured request. Reclamation may affect subsequent execution state,
but this evidence does not establish the mechanism or justify forced GC.

All four trials reported peak owned requests of **one**, including the eight-
client trials. The instrumented long-idle burst had a 94.70 ms client maximum
while mean server request duration was 10.40 ms. This CPU-heavy fixture's owned
work completed serially. Much burst waiting therefore sits outside the owned
request span. Host event-loop scheduling and transport queues are plausible
contributors, but the current measurements do not locate their individual
shares. This is a visibility gap, not evidence of an admission ownership bug.

Two canonical fixture effects also lose identity: `crypto.verifyMacText` and
`kv.getVersioned` are absent from the Node observation kind allowlist and become
`other` (two events per request). The relevant owners are
`packages/provider-node/src/server/observation.js` and the canonical provider
contract. No arbitrary effect-name export is proposed.

## Separate CPU diagnostic

The independent Inspector run recorded 64 warm serial requests, one request
after 180 seconds, and 64 recovery requests. Inspector starts through an RPC
after idle, before HTTP, so this is a perturbed diagnostic rather than a plain
latency comparison. Samples below are filtered to observed server spans.

| Sample location | Warm: 1,135 samples | First post-idle: 105 samples | Recovery: 3,284 samples |
| --- | ---: | ---: | ---: |
| Guest Wasm | 140 | 27 | 446 |
| `redactString` (`canonical-api-runtime.js:172`) | 115 | 7 | 315 |
| Recursive plan visit (`canonical-native-runtime.js:24`) | 60 | 1 | 140 |
| `redactRuntimeValue` (`canonical-api-runtime.js:193`) | 39 | 1 | 108 |

The first diagnostic request was 36.22 ms client / 29.94 ms server. Its samples
were distributed across guest Wasm, host execution/redaction, engine work and
GC (seven samples). The small sample count is not an exact CPU decomposition.
Warm and recovery stacks reveal recurring work, not just a cold event:

- `hasBoundedReadLoop` recursively walks entry, handlers and helpers during
  primary instance memory-budget creation. An immutable build-owned plan trait
  could avoid repeated traversal; generic callers with mutable plans must retain
  validation and mutation-sensitive behavior.
- `redactString` copies, filters and sorts the sensitive-value set for each
  string, and runtime traces repeatedly recurse through values. A request-owned
  prepared redactor could reduce repeated setup, with invalidation when secrets
  are registered. Secret coverage, late registration, hostile objects and trace
  contracts must remain intact. Removing redaction or silently dropping traces
  is not an acceptable optimization.

Sampling supports investigating these costs. It does not establish that either
one caused the post-idle increase or predict the gain from changing it.

## Next bounded work

1. Restore canonical effect identity in bounded observation taxonomy and add a
   way to correlate client latency, host scheduling delay and owned execution.
   Server timing alone cannot explain the burst tail.
2. Isolate repeated redactor preparation and plan-trait scanning, then select
   the smallest contract-preserving optimization with independent parity and
   measured warm/post-idle evidence.
3. Repeat the relevant controls after that change; do not introduce a warmup
   loop or GC policy on the basis of these specimens.

The actual memory-cap experiment remains deferred. These results are not
Fastly evidence, installed-package qualification, or a capacity/support promise.

## Evidence and recovery

[Method and commands](README.md), [aggregate analysis](evidence/analysis.json)
and [identities/attempts/checks](evidence/summary.json) accompany compressed
reports and logs. The main full run passed all 60 windows: 5,760 measured plus
8,192 warmup responses, four graceful closes, zero failures/rejections/dropped
observations, and zero retained owners/effects/cleanup at window boundaries.
The CPU full run passed 129 measured plus 2,048 warmup responses; its failure,
rejection and observation-loss counters were separately checked as zero.
Raw CPU profiles and synthetic credential-bearing consumer builds stay local.

Main source: `03f22f5775fe6374a443cb286005b3478a25de4d`. CPU source:
`105f85a6bdbf8e8b1ec53f5c9cb59bda941f5ebb`. Both full runs had empty tracked
diffs; their harness/build/runtime hashes identify the exact measured bytes.
The CPU probe compiled its own fixture and is not the main campaign's build.
Baseline remote `latest` was `42e145373cf9a2418f0c7f33ff5019da18ae9e51`,
whose tree equals the local starting commit. Final additions are documentation,
registry wiring and retained evidence; measured harness hashes are checked.

The first machinery smoke failed because a source guard matched a validator
function definition as well as its call. It was narrowed to the exact statement;
the second smoke passed. Both attempts and the original harness archive remain
available. Early smoke source revisions alone do not identify untracked harness
files; use their recorded hashes and the retained archive. Quick runs validate
machinery only. Final focused checks are development evidence; broad CI profiles
remain separate.
