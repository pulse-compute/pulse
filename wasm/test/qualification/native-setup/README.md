# Native execution setup investigation

See [findings and the implementation decision](FINDINGS.md).

This evidence-only investigation measures the production Node Native launcher's
repeated primary-Wasm setup. It changes no production code, public API, authority,
admission or recovery policy. No named Entry Point covers the combined provider
measurement; ordinary root/wasm instructions apply. Qualification fixtures and the
test registry are the owners; the shared heap census accepts explicit lane names.

## Reproduce

Use the lockfile-pinned dependencies and built workspace facades. Each command
refuses an existing output directory and retains incremental reports on failure.

```sh
node wasm/scripts/run-wasm-tests.cjs --task node-native-setup-smoke --no-report
node wasm/test/qualification/native-setup/run.cjs /absolute/fresh/profile
node wasm/test/qualification/native-setup/run.cjs /absolute/fresh/retention --retention
node wasm/test/qualification/saturation/heaps.cjs /absolute/fresh/retention baseline constructor reuse idle
```

The full lanes are also registered as `node-native-setup-profile` and
`node-native-setup-retention`. They are local source-workspace evidence, not
installed-package, hosted-provider or production-service qualification. A
10-minute parent deadline, 30-second RPC deadlines and 15-second HTTP deadlines
bound the probe. Children exit when the parent disconnects.

Each run builds one composed application: RS256, HMAC, trusted time, schema
projection and fixed-key insert/read/delete. Sixteen independent fixed keys
allow concurrency 1, 8 and 16 without conflicting writes. Every lane within the
run uses the same Wasm bytes, key and bearer fixture. Requests assert status and
body; keys return to empty after each cycle. Credentials are generated locally
and are never included in reports. Raw heap snapshots can contain synthetic
credentials; retain them locally and publish only reviewed aggregate censuses.

## Measurements and controls

The performance lane uses sequential fresh processes in baseline/constructor/reuse/reuse/constructor/
baseline order at each concurrency. Each trial warms 128 requests, then measures
512, retaining only fixed aggregate counters in the server. Client latency rows
are bounded to one batch and live in the separate parent. Three additional
1,024-request instrumented trials measure validation, module construction,
static ABI inspection, Wasm SHA-256 and fresh instance construction separately.
Instrumentation counts successful calls and elapsed wall time; it is not an
allocation profiler, CPU stack sample or exclusive CPU attribution. Child CPU
comes from `process.cpuUsage`; snapshot deltas include end-of-trial collection.

Production now uses constructor-first validation. To preserve the comparison,
the harness reconstructs the historical explicit-validation setup under exact
source guards, in the child process only. `baseline` uses that historical setup;
it is not the current production implementation. `reuse` inserts only the
experimental build-object cache, with no per-request timing or identity probes.
`constructor` keeps fresh modules and uses their constructor's validation instead
of a separate `WebAssembly.validate` pass, mapping CompileError to the existing
invalid-Wasm diagnostic while rethrowing other errors.
`profile`, `constructor-profile` and `reuse-profile` also record phase timings and verify every primary
instance and exported memory is new, using non-retaining WeakSets. Timing values
are observational; the uninstrumented alternating trials own the comparison.

The retention lane runs baseline/constructor/reuse/idle children together, with identical
warmup, followed by eighteen 512-request rounds at a minimum ten-second cadence
and concurrency eight. The idle control warms but receives no measured requests.
Every quiet point requires zero handlers, owners, pending effects and cleanup,
and equal active-resource inventories. Two explicit collections precede each
sample. Snapshot collection before and after is separately identified; it can
change reported heap usage. Memory/RSS are not allocation rates, dominator
analysis or proof of indefinite boundedness. Paired memory lanes share host CPU
and their timings must not be used for the performance comparison.

## Scope of the reuse experiment

`instrument.cjs` hooks exactly one private Native-host source file in the child.
Exact string guards reject changed source. It reuses primary `WebAssembly.Module`,
static module shape and Wasm hash for one compiled-object/plan/Buffer identity.
Per-instance initialization, ABI version, embedded plan hash, schema bridge,
request budget, effects, continuation state and guest memory remain fresh.
Codec generation already belongs to the production launcher build.

This is not a shippable prepared-module API. Its inputs are the loader's stable
fixture objects; identity checks do not detect in-place byte or plan mutation.
A production implementation must establish immutable, defensively copied
build/plan/artifact ownership and an unforgeable prepared handle, reject plan
substitution, and preserve the generic mutable-input path's existing validation.
It must not accept a caller-supplied module as evidence that bytes/plan were
admitted, or share instances, memory, imports, budgets or provider authority.

The optional `preload.cjs` applies the experiment to the existing `node-launcher`
fixture via `NODE_OPTIONS=--require /absolute/path/preload.cjs`. This is a local
regression check of the stable build path, not qualification of arbitrary host
API callers or a production cache contract.

`preload-constructor.cjs` applies the constructor-only control to the same public
fixture. `assert-constructor.cjs` now exercises unmodified production code and
shares its acceptance cases with the regular `canonical-native-wasm` regression.
It checks malformed and subsequently mutated bytes,
raw-buffer callers, missing ABI, mismatched plans, fresh modules/instances/memory
and propagation of non-CompileError failures. It also rejects a redundant
explicit validation call and verifies the existing invalid-Wasm error fields
before provider preparation. No new throughput or retention claim follows from
these functional checks; the dated findings remain the original measurements.
