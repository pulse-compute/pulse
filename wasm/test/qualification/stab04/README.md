# STAB-04 sustained operation and recovery

This evidence-only task measures the composed STAB-03 consumer on its admitted
Node JavaScript target. It makes no change to runtime behavior or release gates.
No single named Entry Point covers this installed measurement; the ordinary
root/wasm instruction chain applies, with the test registry as the additional
evidence owner.

From a clean committed checkout with the pinned toolchain:

```sh
node wasm/scripts/run-wasm-tests.cjs --task stab04-evidence-contract --no-report
node wasm/scripts/run-wasm-tests.cjs --task stab04-installed --no-report
```

The installer packs all candidate packages, installs outside the checkout and
checks installed bytes before and after execution. It first reruns the complete
STAB-03 proof on those same bytes, retaining Native blockers in a separate proof.
It then builds a composed consumer with authenticated read/delete routes for
verification and bounded data cleanup. The proof and campaign are distinct;
Native compilation rejection cannot count as sustained Native execution.

## Campaign

After warmup, three cycles each execute four ten-second phases:

| Phase | Controlled condition |
| --- | --- |
| Normal | Four command offers and two asset requests per 200 ms tick; two independent worker loops. |
| Contention | Four concurrent offers share an idempotency key; KV preparation waits 10 ms; shared HTTP admission remains bounded. |
| Outage | Projection inserts fail before dispatch; foreground command writes continue. Every eighth committed command loses its acknowledgement and requires explicit identical replay. |
| Recovery | Provider behavior returns to normal while new work continues; measure recovery of the pre-existing backlog. |

The controller bounds foreground requests at eight, worker loops at two and
pending jobs at 256. The measurement host admits eight concurrent requests.
Rejected admission returns 503; client retries are explicit and counted. Producer
scheduling lag, skipped asset offers and dropped command offers remain visible.
This is a finite paced experiment, not an unbounded capacity claim or a production
scheduler. The projection outage and waits are injected in the installed Node KV
reference implementation, not caused by a real remote service. The HTTP adapter
is installed product code; admission, fault controls and measurement are harness
code, not a qualification of the public production launcher.

Every confirmed command must produce the exact expected projection, which is read
through authenticated HTTP before both records are deleted. Commit counters must
equal unique accepted/projected jobs, including uncertain replay. All work must
drain within 20 seconds after offered load stops. Each cycle ends with zero
requests, sockets, pending effects, injected waits and retained application rows;
active resource counts must match the warm baseline. The report must cover all
twelve phases and exercise both outage and acknowledgement-loss controls.

## Measurement and attribution

The server runs in its own process, excluding the compiler, request generator and
retained result rows. It samples RSS, heap, external and array-buffer memory every
100 ms; these are sampled peaks, not hard peak bounds. Equal-state quiet points
force GC twice and record memory and active resource types. Report both the
post-warmup delta and fitted heap slope. A finite stable trend is not proof that
the runtime is leak-free, and RSS allocator retention is not itself a leak.

Client p50/p95/p99 include loopback HTTP. Reports separate successful and failed
responses. Server elapsed time is split into the **union** of observed effect
intervals and the residual; overlapping parallel work is not double counted.
Per-kind effect sums and injected provider wait are retained separately and must
not be added to union wall time. Residual time includes application, runtime,
transport, instrumentation and GC; it is not labeled runtime overhead.

A separate five-second window samples CPU leaf frames after the main memory
campaign. Categories distinguish generated application code, runtime, provider,
other Pulse packages, measurement host, platform/unattributed, idle and GC.
Sampling attribution is approximate; native crypto may appear under the platform
category. Profiling overhead and its retained samples are excluded from the quiet
memory trend. Timing values are observations, not invented RC latency SLOs.

`requests.json` retains request timings and producer/worker progress;
`campaign.json` contains phase statistics, recovery, resource and memory results.
The receipt binds those artifacts, harness source, candidate tree and package
hashes. Failed attempts retain partial observations. This JavaScript receipt makes no Native or hosted Fastly claim. Cross-process KV
durability and downstream-application qualification remain outside this campaign.


## Native sustained-operation extension

Run the independent Native lane from a clean committed checkout:

```sh
node wasm/scripts/run-wasm-tests.cjs --task stab04-evidence-contract --no-report
node wasm/scripts/run-wasm-tests.cjs --task stab04-native-installed --no-report
```

This lane packs the candidate's 20 packages, verifies their isolated installed
closure before/after execution, runs the public launcher regression on both
targets from those same installed packages, and builds the composed fixture with explicit
`node-native` selection. The same controller runs all twelve phases through
loopback HTTP. The measured child executes the retained Wasm through the installed
Native engine and Node request/response adapters. Admission, storage authority,
fault injection and instrumentation are test code; this does not qualify the
production launcher or a remote provider. No JavaScript handler executes the app.
The earlier composition matrix remains its own evidence; this lane records its
own build, source, package and harness identities rather than reusing its result.

Native observations include per-request terminal value-handle counts, continuation
counts, exact Wasm identity, invocation-closed callbacks, provider disposal calls,
and 2 MiB guest memory capacity. Each completed request must close its invocation
exactly once. Quiet points additionally require no active request capture or
response body, and all started invocations completed, closed and disposed.
Terminal value handles are not retained-handle counts; fixed guest memory is not
process RSS. Fresh request instances match the installed execution API; this does
not qualify a pooled/reused instance. Equal-state process samples and observed
resource counts expose retention trends without promising leak freedom.

Outage faults happen before projection dispatch; acknowledgement loss happens
**after the command commits** in the installed local KV reference. Reconciliation
must recover exactly that value, with unique commit and projection counts matching
confirmed jobs. Every recovery phase must finish its old backlog while new work
continues, and the campaign must drain after load stops. No remote service outage,
cross-process durability, or Fastly hostcall failure is claimed.

Native timing splits the union of provider preparation/dispatch intervals from
residual wall time. Provider intervals include any nested guest crypto calls; other guest work stays
in residual time. These intervals are not directly comparable to JavaScript effect observations.
CPU sampling reports Wasm frames as unattributed guest work. Latencies, sampled
peaks and post-GC memory slope are observations, not newly defined release SLOs.
The Native receipt is distinct (`pulse.stab04-native-installed.v1`) and explicitly
keeps `hostedQualified: false`. Do not substitute it for hosted acceptance.


The initial Native campaign exposed a response realization defect: chunk-backed
asset bodies became `[object Object]` through the Node HTTP boundary. The public
launcher now realizes these chunks as byte streams. Its Native/JavaScript launcher
regression checks UTF-8 asset contents and empty HEAD bodies; focused conversion
checks also cover binary chunks. The measurement host uses that same installed
conversion helper. Failed campaign and reproduction attempts remain separate
from the repaired-candidate receipt.
