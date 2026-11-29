# Scheduling visibility findings

The new diagnostic separates pre-dispatch waiting from Pulse owned execution.
The last request in the eight-client burst after 180 seconds quiet took 124.22 ms:
107.08 ms elapsed before Node's HTTP dispatch, then 17.11 ms in owned execution.
From first dispatch to final snapshot, event-loop utilization was 99.93% and peak
owned requests remained one. Together with sequential dispatch, this is evidence
of a busy event loop serializing this CPU-heavy fixture, not spare CPU capacity
indicated by a low owner count. It does not assign every millisecond of the
pre-dispatch gap to the server: client scheduling and transport are included.

## Post-idle burst

Each row is one request in the first eight-client wave, not a percentile.

| Request order | Client latency ms | Before dispatch ms | Owned duration ms | Connect ms |
| --- | ---: | ---: | ---: | ---: |
| 1 | 44.59 | 6.18 | 38.23 | 4.95 |
| 2 | 52.19 | 41.94 | 10.03 | 2.16 |
| 3 | 59.91 | 52.08 | 7.81 | 2.05 |
| 4 | 71.03 | 62.32 | 8.61 | 2.00 |
| 5 | 84.79 | 71.20 | 13.61 | 1.98 |
| 6 | 99.68 | 88.59 | 11.12 | 1.92 |
| 7 | 106.66 | 99.91 | 7.16 | 1.86 |
| 8 | 124.22 | 107.08 | 17.11 | 1.69 |

The last request connected in 1.69 ms and its request-finish-to-dispatch gap was
105.37 ms. Connection establishment alone does not explain its tail. Owned work
was serial, and later dispatches occurred as earlier requests completed. The
last-request example therefore exposes queuing that admission/owned phase timing
cannot see. Increasing admission limits alone would not remove this fixture's
synchronous CPU demand.

Warm eight-client first-wave maxima varied from 36.04 to 87.93 ms; their maximum
pre-dispatch gaps ranged from 32.43 to 73.67 ms. After five seconds quiet, the
maximum client latency was 92.57 ms and pre-dispatch gap 86.07 ms. Waiting is not
exclusive to long idle. The 180-second eight-client recovery tail median was
61.65 ms; this single run is not a capacity guarantee or performance improvement.

The serial first request after 180 seconds measured 31.18 ms client, 3.43 ms
before dispatch and 29.12 ms owned duration. Server completion was observed
1.54 ms after client response completion; that signed residual is retained, not
clamped away. Client receipt can precede server finalization. Callback timestamps
approximate owned start, and tiny negative residuals are expected in some rows.

## Event-loop evidence and limits

The request-period utilization was 100% in the serial specimen and 99.93% in the
eight-client specimen. This includes observer and snapshot overhead; it is not
application-only CPU utilization. The histogram's 180-second window maxima were
69.27 ms (serial) and 79.04 ms (eight clients), with roughly 17,700 samples each.
Those samples include quiet time and cannot be assigned to the measured burst.
Short windows sometimes had zero samples, reported as null statistics. The
histogram is supporting host context, not a request-latency decomposition.

AsyncLocalStorage, public observations and timer sampling perturb this process.
The prior plain campaign remains the control for uninstrumented behavior; the
numbers here must not be compared as a speedup. One long-idle specimen per
concurrency and shared-host variability limit inference. See [method](README.md).

## Production correction and next optimization

`crypto.verifyMacText` and `kv.getVersioned` now retain their canonical names in
the existing Node observation allowlist. Both occurred exactly once per measured
request; no fixture effects became `other`. Arbitrary names still become `other`,
and failure records disclose no provider exception or value. Launcher regression
covers success, failure, unknown names, accounting and privacy alongside existing
Native/JavaScript lifecycle coverage.

The next optimization target is repeated redactor preparation identified by the
previous CPU probe. Keep preparation request-owned and invalidate it when new
secrets enter the set; preserve generic mutable-input behavior, hostile-object
handling, trace contents and redaction semantics. Benchmark it in isolation and
with these warm/post-idle controls before claiming a gain. Repeated plan scanning
remains a second target requiring an immutable build-owned boundary. This change
does not alter either implementation or add a worker pool, warmup loop or GC policy.

## Completed evidence

The full run passed both fresh sequential trials and all 30 windows: 2,880 measured
plus 4,096 warmup responses, no failures/rejections/lost observations, zero retained
owners/effects/cleanup at boundaries, graceful closes and exit zero. The machinery
smoke also passed. Source `94671197010bf2300ee5121e60db3493e913c1bf` had an empty
tracked diff. Source, harness, runtime, fixture and build identities accompany the
[compressed reports and check manifest](evidence/summary.json). Raw synthetic
credential-bearing consumers remain local. Baseline remote `latest` was
`48f687b413fbb3cc6df0e97833ef8a2b667bd2de`; its tree matches the local parent.

Focused launcher/correlation/suite tests and local repository checks are separate
from broad CI qualification. Actual memory-cap work remains deferred. No hosted
provider, installed-package or support-limit claim follows from this experiment.

Initial maintainer/docs/documentation-contract checks failed because the guide edit
made the generated context index stale. The pinned `context:build` regenerated
its canonical and installed copies; both failed logs and successful retries are
retained. These generated example artifacts are separate from the measured fixture.
