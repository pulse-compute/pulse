# Native setup: attribution and optimization decision

2026-11-28. Product baseline: `latest` at
`1dcfd47c5628ec6b47b91f3d44332194749cdc95`, tree
`da106366f57ac85e8a976871ea2ec26fc7072d85`. Production code is unchanged.
The [method and limitations](README.md) distinguish raw alternating trials,
instrumented attribution, paired retention and the child-only prototypes.

## Decision

Prioritize removing the redundant explicit `WebAssembly.validate` pass while
retaining fresh module construction and existing per-instance checks. The
constructor itself rejects invalid Wasm, and the constructor-only prototype
preserves the existing invalid-Wasm diagnostic and propagates other failures.
Full build-owned module reuse removes additional work but introduces immutable
admission/ownership requirements. It is not the first optimization justified by
this measurement, and neither prototype should be called a retention fix.

This investigation qualifies the direction; it does not ship either prototype.
A production patch should preserve the current generic mutable-input behavior,
error contracts, provider authority and instance isolation. The bounded patch
and acceptance cases are specified below.

## Attributed primary-module setup

The final profile used one 109,906-byte composed Wasm artifact for all trials.
RS256, HMAC, trusted time, schemas and fixed-key conditional KV are exercised.
These are local Node 24.18.0 source-workspace results on one application shape.

| Phase | Calls in baseline attribution | Mean wall ms/request |
| --- | ---: | ---: |
| Explicit Wasm validation | 1,024 | 0.537 |
| Module construction | 1,024 | 0.095 |
| Static ABI inspection | 1,024 | 0.085 |
| Wasm SHA-256 | 1,024 | 0.119 |
| Fresh instance construction | 1,024 | 0.227 |

The four reusable setup phases total about **0.836 ms/request**. The separate
validation pass accounts for about 64% of that measured setup time. These are
synchronous phase wall times, not exclusive CPU samples or the complete cost of
execution, JIT/background compilation or allocation. Fresh-instance time is
listed separately and is not removed by either prototype.

Constructor-only attribution records zero explicit validation calls and 1,024
fresh module, ABI and hash operations. Full reuse records no measured validation,
module, ABI or hash operations after warmup, while recording 1,024 fresh instances.
The profile modes assert unique primary instances and exported memories.

## Alternating performance trials

Each concurrency uses baseline/constructor/reuse/reuse/constructor/baseline,
with fresh processes, 128 warmup requests and 512 measured requests per trial.
All variants within this run use exactly the same build and auth fixtures. No
other qualification or build command was run concurrently with this final
performance run. The hosted execution machine is not a dedicated benchmark host.

| Concurrency | Baseline CPU ms/request | Constructor-only | Full reuse |
| --- | ---: | ---: | ---: |
| 1 | 12.890 | 11.154 | 11.028 |
| 8 | 14.799 | 10.366 | 10.156 |
| 16 | 11.546 | 11.299 | 10.982 |

These are the combined CPU totals divided by 1,024 measured requests per cell;
CPU includes end-of-trial explicit collections. Corresponding aggregate HTTP
throughput is:

| Concurrency | Baseline requests/s | Constructor-only | Full reuse |
| --- | ---: | ---: | ---: |
| 1 | 142.31 | 154.73 | 158.51 |
| 8 | 111.49 | 163.10 | 175.08 |
| 16 | 152.42 | 134.07 | 158.81 |

Variability matters. At concurrency eight, baseline p95 changed from 70.46 to
141.73 ms across its two trials. At sixteen, constructor-only p95 changed from
245.18 to 121.16 ms; its aggregate throughput was worse than baseline despite
slightly lower measured CPU. These observations support avoiding redundant work,
not a universal throughput/p95 promise or a precise production savings estimate.
The marginal full-reuse benefit over constructor-only is too small and variable
to justify skipping the immutable admission work required for a safe cache.

## Retention

The final run completed 9,216 measured cycles in each active lane after 256
warmup requests, over approximately 180.3–180.7 seconds. Baseline, constructor-only,
full reuse and idle used the same artifact and fixture within that run. All quiet
points had zero handlers, owned requests, effects and cleanup; resource inventories
matched and every lane drained cleanly. No other qualification/build command ran
concurrently with this final memory comparison.

All deltas below are decimal MB:

| Measure | Baseline | Constructor-only | Full reuse | Idle |
| --- | ---: | ---: | ---: | ---: |
| Quiet heap growth | +1.268 | +1.282 | +1.221 | +0.063 |
| Late-half heap growth | +0.168 | +0.176 | +0.164 | +0.016 |
| RSS growth | +108.990 | +99.164 | +88.502 | −4.850 |
| Heap growth after final snapshot collection | +0.677 | +0.685 | +0.623 | +0.063 |

External-memory growth was +56 bytes and array-buffer growth +16 bytes in each
lane. Forced-GC sampling and heap-snapshot collection do not produce equivalent
observations. Full reuse removes only about 47 KB of sampled heap growth in this
run; late-half growth remains similar. The lower RSS observation is not evidence
of bounded native memory or a leak fix. A shallow census is retained, not a
root-retainer/dominator or allocator analysis.

The final performance and retention runs total **39,936 measured cycles**,
excluding warmup, smoke and superseded exploratory attempts. Residual retention
needs its own allocation/retainer and native-memory investigation; eliminating
setup work is not a substitute for that diagnosis.

## Safety qualification and production acceptance

Both prototypes passed the existing public `node-launcher` regression, including
Native/JavaScript budgets, admission, cancellation, deadlines, orphan body cleanup,
forced close/restart, schema identity isolation and the status-age regression.
The constructor-only negative proof also passes:

- Invalid bytes still produce `PULSE_CANONICAL_NATIVE_WASM_INVALID`.
- Bytes mutated after a prior successful invocation are rejected; restoring them
  allows a healthy invocation. Generic callers do not gain a hidden cache.
- Valid Wasm missing the required ABI and mismatched plan hashes are rejected.
- Raw Buffer plus explicit plan callers remain supported.
- Independent calls use different modules, instances and memories.
- Non-CompileError construction failures propagate unchanged.

The smallest production change is to construct the module once per invocation,
translate `WebAssembly.CompileError` to the existing canonical invalid-Wasm error,
and retain all ABI, guest initialization, schema, embedded plan-hash and lifecycle
checks. Preserve error timing/metadata and avoid introducing global cache state.
Rerun the listed negative cases, `node-launcher` and Native runtime regressions
against that production patch; prototype evidence does not substitute for them.

If full reuse is later pursued, require a defensively copied and immutable
plan/artifact snapshot, private Wasm ownership and an unforgeable prepared handle.
Reject plan substitution; keep the generic mutable-input path validating current
bytes. Never accept a caller-supplied module as proof of admission. Keep all guest
instances, memory, imports, budgets, continuations, provider bindings and cleanup
request-owned. The experimental identity-keyed cache does not detect in-place
input mutation and is deliberately unsuitable as a production API.

## Attempts and provenance

The final comparison is `native-setup-profile-03`; the balanced retention run is
`native-setup-retention-02`. Earlier successful runs are retained as exploratory
attempts, not pooled into final performance claims. The first quick probe preceded
a correction preserving the source file's strict-mode directive. The first full
comparison/retention included per-instance WeakSet checks in the untimed reuse
lane; those checks were moved to instrumented modes. The second performance run
overlapped that exploratory retention and is not used for throughput conclusions.
No product/test failure was hidden by these measurement refinements.

Reports, reviewed heap censuses, exact tested harness/source archives, terminal
logs and a machine-readable summary accompany this file under `evidence/`.
Raw heap snapshots stay local because they can contain synthetic credentials.
