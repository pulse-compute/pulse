# Production build-owned schema codecs

2026-11-28. Follow-up to the [saturation investigation](FINDINGS.md).
The Node Native production loader now creates schema preflight codecs once,
after plan/Wasm/package integrity checks, and supplies the same object to ABI
preflight and every invocation. Ownership is per launcher, including restart;
there is no process-global cache or public codec injection option. The Native
host continues to create each guest instance, memory, schema bridge, request
budget and effect lifecycle separately.

No named Entry Point covers this provider implementation. The ordinary
root/packages/wasm/docs instructions apply. Owners are the Node build loader,
`node-launcher` regression, canonical Node guide/current contracts, generated
documentation context and this retained evidence. This is hardening within
existing semantics, touching provider-registry and runtime-target-fluidity paths.

## Behavioral evidence

`node-launcher` passed its public Native/JavaScript lifecycle fixture and the new
local implementation regression. The latter observed exactly three codec
constructions and three preflights for three launchers over 26 HTTP executions.
Two builds deliberately reuse `app.Value` with different number/string fields;
concurrent requests cross a real HTTP effect suspension (11 upstream requests
at peak), preserve per-request values and project unknown fields away.

Wrong types, missing fields and malformed JSON fail, as does invalid output.
Unhandled schema errors retain the launcher's existing sanitized 500 response;
this work does not change error-to-HTTP policy. Healthy requests recover after
errors, cancellation and deadline expiry. Restart works after the original build
directory is moved, without generating another codec. A second launcher over
the same build receives its own codec object. Plan, Wasm and package tampering
remain rejected before generation; public codec injection remains rejected.

`schema-codecs` passed the existing cross-target codec/boundary suite (including
optional properties, scalar records and nested JSON). `node-saturation-smoke`
passed both targets' admission, retry, cancellation, deadline, forced cleanup
and restart probes. These are source-workspace/local fixtures, not installed
package or deployed-provider qualification.

## Production retention rerun

Command (no experimental override):

```sh
node wasm/test/qualification/saturation/run.cjs /absolute/fresh/output --composed
node wasm/test/qualification/saturation/heaps.cjs /absolute/fresh/output
```

Node 24.18.0. The run started from clean local commit
`0b38584d6f4ac2250593cf6110af7356ae4a7d84`, tree
`dd82b16591e3185952bedb6536bc1f955ff4318d`. Its runtime bytes are the final
production change; subsequent changes correct the test fixture and regenerate
documentation, then retain evidence. Exact tested loader/harness sources and
hashes accompany the original report. Each active lane completed 9,216 measured
cycles after 256 warmup requests, over approximately 181 seconds. All checkpoints
had zero active/owned requests, pending effects and pending cleanup, with equal
active-resource counts. All lanes drained cleanly.

All values below are decimal MB; sampled deltas compare baseline and final
quiet forced-GC checkpoints.

| Measure | Observer off | Observer on | Idle control |
| --- | ---: | ---: | ---: |
| Quiet heap delta | +1.269 | +1.307 | +0.059 |
| Late-half heap delta | +0.155 | +0.158 | +0.011 |
| RSS delta | +92.418 | +146.887 | 0 |
| Heap delta after final snapshot collection | +0.644 | +0.679 | +0.059 |

External/array-buffer deltas were +16 bytes in every lane. Snapshot collection
changes the heap observation; ordinary forced-GC samples and the final snapshot
must not be treated as equivalent measurements. Code and hidden metadata dominate
the shallow snapshot growth; this is not a dominator or native-memory analysis.

The earlier unmodified composed run measured +2.245/+2.904 MB of quiet heap,
and its experimental codec reuse measured +1.270/+1.266 MB. This production run
is consistent with avoided codec-generation work, while residual heap and RSS
growth remain. RSA fixtures, artifact hashes, engine history and machine load
differ across runs. Other local verification ran during part of this probe;
there is no controlled throughput/latency improvement claim or leak-free claim.
The report's `codecBuilds` field counts only the historical experimental wrapper
and is zero here; factory construction counts come from the separate regression.

## Reproducibility and check record

- `evidence/schema-codecs-production-report.json.gz`: original completed report.
- `evidence/schema-codecs-production-heap-census.json.gz`: reviewed shallow census.
- `evidence/schema-codecs-production-source.tar.gz`: exact tested loader/harness.
- `evidence/schema-codecs-validation-logs.tar.gz`: terminal checks and failed attempts.
- `evidence/schema-codecs-validation.json`: hashes, outcomes and tested identities.

The launcher fixture's first four attempts failed while developing its
instrumentation/config/source/expected HTTP status. Attempt five passed; all
failed logs are retained. Initial maintainer/documentation checks found stale
generated context data after the canonical guide changed. `npm run context:build`
regenerated it with pinned Node 24.18.0; all three checks passed on retry.
`npm run docs:sync`, TypeScript workspace build, scope classification and
`git diff --check` also passed. Broad CI remains a separate PR checkpoint.
Raw heap snapshots contain synthetic credentials and remain local analysis inputs.
