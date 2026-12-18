# CACHE-00 · Baseline and fixture matrix

## What ran on the pinned checkout

See [baseline.json](baseline.json) for source and artifact hashes, task
selection and outcomes. From the repository root at that commit, on a clean
tree with the pinned toolchain available, run the following commands. Use
fresh report paths outside the checkout for every attempt.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
node wasm/scripts/run-wasm-tests.cjs --list
out=$(mktemp -d)
node wasm/scripts/run-wasm-tests.cjs --task lifecycle-contract --task native-lifecycle --task fastly-lifecycle --task lifecycle-foundation --report "$out/lifecycle.json"
node wasm/scripts/run-wasm-tests.cjs --task grip-terminal --task fastly-router-terminal --task cli-report-host-extensions --task fastly-native-platform-capabilities --report "$out/terminal.json"
node wasm/scripts/run-wasm-tests.cjs --task package-reachability --task package-exports --task terminal-installed --task terminal-qualification-contract --report "$out/package.json"
node wasm/scripts/run-wasm-tests.cjs --task config-secrets-kv-redaction --report "$out/redaction.json"
```

The registry run used ABI fixtures and skipped optional local HTTP replay.
The four affected scripts then ran separately with Viceroy 0.22.0. These
exercise existing transport behavior, independent of cache transactions.

```sh
export PULSE_VICEROY_BIN=/absolute/path/to/viceroy
for check in transport-recovery fetch-deadlines send-error-detail transport-details; do
  node "wasm/test/provider/assert-fastly-$check.cjs" || exit 1
done
```

The installed harness tests absent and unused imports in **different** source
files. Both binaries were 23,444 bytes with zero cache imports. Their hashes
differ. Its separate same-plan control emitted byte-identical Wasm with and
without unused declarations. Use that distinction again in CACHE-04A.

### Spike delta

Compared the untouched npm RC.1 control files with `latest` by SHA-256. The
shared contract, Fastly selector and lifecycle bindings, shared emitter source,
CLI evidence validator and mock host match. The Native driver changed in
[#651](https://github.com/pulse-compute/pulse/pull/651). Preserve whole field
matching, longest secret precedence and one-pass marker handling. The spike
patched installed GRIP files and used a fixed key prefix and age. It selected
by result shape and emitted a private transaction slot. Do not carry over
the package identity, permissive object test, global slot or prototype tags.

| Probe | Observed on the pinned branch |
| --- | --- |
| Shared admission | Only `terminal-request-backend.v1` advertised. Adding `cache-text.spike` or `cache-text.v1`, or normalizing the generated spike contribution, fails with `PULSE_HOST_EXTENSION_PROTOCOL`. |
| Fastly selector | The spike Router plan fails with `PULSE_HOST_EXTENSION_PLACEMENT` before returning dispatch. |
| Final binary audit | Auditing the transaction Wasm with its spike policy fails with `PULSE_HOST_EXTENSION_IMPORT` on policy identity. |
| CLI | The branch parsed the installed Fanout report. The row validator in `wasm/packages/cli/src/internal/report/host-evidence.js` rejected the spike inventory with `REPORT_HOST_IDENTITY`. |

The companion `Fastly-Native-Cache-Spike.zip` is an external fixture. Use its
`reproduce.sh` in a disposable directory to regenerate the RC.1 artifacts.
Compare the clean `control/node_modules` contents, never the patched install.
Run [probe.cjs](probe.cjs) from this PR with two absolute paths, the built
baseline checkout and the disposable build's `demo/dist` directory. The
negative assertions are specific to the pinned branch.

```sh
node docs/internal/cache-00/probe.cjs "$BASE_CHECKOUT" "$SPIKE_ROOT/demo/dist"
```

For the fault replay, stage `faults.cjs` and the transaction
binary in a fresh directory and point its local `node_modules/@pulse-compute/provider-fastly`
at the branch package. Compare `proof/faults.json` byte for byte. The eight
audit cases run separately with the original patched install and its stock
control. These checks exercise a prototype binary. They do not establish
that the branch can compile returning cache effects.

## Acceptance matrix for future implementations

Use [the contract](README.md) for ownership and limits. The following rows
are expected outcomes, **not passing candidate tests**. From this PR's root
run `node docs/internal/cache-00/vectors.cjs` for standalone key, TTL, fill and
read fixtures. The exported vectors include expected outputs for driver tests.

| Gate | Stimulus | Required observation |
| --- | --- | --- |
| 01 · admission | Selected operation, repeated uses, absent package, unused contribution | Exactly one owned compatible artifact per used operation. Separate use sites. Same-plan omission leaves imports and bytes unchanged. |
| 01 · rejection | Stock reader given new service, unknown service, wrong target, ambiguous contribution, grouped call, changed source, wrong signature, omitted import | Port all eight spike checks. Require protocol, protocol, target, conflict, placement, source, signature and import errors respectively. Pin legacy behavior to the old reader. |
| 01 · provenance | Substitute owner, contract, service, operation, static resource, input index, result kind, entry, digest, signature or final artifact | Fail at the earliest applicable gate. Recheck exact identity and service-specific shape in report, compare and replay. Never infer invocation from an observed import. |
| 01 · terminal isolation | Direct GRIP handler and Router, ordinary sibling, independent package, mixed plan, indirect terminal return | Positive terminal controls retain token and response authority. Reject both mixed orders even across routes and reject token escape. |
| 02A · authoring | Alias, shadow, computed key/text, mismatched context, grouped call, tail return, unsupported target | Bind by symbol. Accept only valid local awaits. Report the authored location. No GRIP dependency or automatic fallback. |
| 02B · values | Fresh, empty, split multibyte, exact cap and EOF, stale with/without obligation, short reads, malformed text, overflow | Preserve exact text. Miss only on an assigned obligation. Bypass stale without one and oversize. Reject malformed lengths or encoding. No truncation. |
| 02B · bounds | Missing budget, invalid key or TTL, fractional TTL, deadline on entry, partial write, zero progress | Reject missing budget at build. No lookup on invalid key. No insert on invalid fill. Check every count and abandon an incomplete writer once. |
| 03A · ownership | Miss → fetch → fill, early return, explicit cancel, competing lookup, wrong key, old claim, duplicate fill or settlement | One matching consumption, one delivery per ticket. No substituted writes or authority transfer. Close outstanding resources once. Next invocation starts empty. |
| 03B · host faults | Replay the 16 named traces in the receipt, then inject cancel/abandon failure, short write, corrupt count, ambiguous insert and writer close failure | Preserve primary failure and separately record cleanup. No blind retry. Exactly one downstream send for a completed response. No second send on failure. |
| 03B · time | Delayed leader, follower timeout, leader interruption, trap, late completion and later retry | Measure elapsed and overrun against the original deadline. No late fill or stale delivery. Require bounded recovery and a subsequent successful leader before promotion. |
| 04A · isolation | Change each key field, remove a grant while warm or waiting, change revision without purge, corrupt origin, roll back | Recheck policy, isolate every dimension, suppress denied or superseded bytes, reject bad fills. Verify the new winner independently of old TTL. |
| 04A/B · measurement | Identical live, prepared, simple and transactional controls. Ten cold bursts of 12 per cache variant plus warm, expired and post-publish reads | Compare exact bytes and current checks, count reads and cleanup, record p50/p95, hashes and POPs. Target one origin fetch per healthy same-key single-POP transaction burst. Separate mixed POPs and additional rechecks. |

For the transactional pair the spike observed `fastly_cache` functions
`transaction_lookup(5)`, `get_state(2)`, `get_body(4)`, `transaction_insert(4)`,
`transaction_cancel(1)` and `close(1)`. Numbers are i32 parameter counts and
every result is one i32. Lookup must retain cancellation for early exits, even
without a fill site. Select insertion only for fill. Resolve shared imports once
with identical signatures. Validate provider-owned HTTP body operations
separately, including abandon. Keep simple insertion as a benchmark control.
