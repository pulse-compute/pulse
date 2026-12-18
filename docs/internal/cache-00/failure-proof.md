# CACHE-03B · Failure and timing proof

**Keep synchronous transactional lookup experimental.** In five local runs
the waiting handler returned HTTP 504 after 1,307–1,327 ms on a 1,000 ms
request budget. Rejecting a late result works. A hard wall-time bound on
the blocked call is unproven. Do not promote the transactional path on this
evidence. No hosted Fastly service was tested.

## What ran

The [harness](../../../wasm/test/provider/assert-fastly-returning-faults.cjs)
builds a disposable external package with one deliberate trap and a provider
test observer for duplicate delivery. Neither injection ships in a package.
The provider owns the request deadline, settlement and a sticky cleanup
diagnostic. The fixture owns cache operations, cancellation and handle cleanup.

- Based on `latest` at `16b0218ad133853d3c5c7d49953edd5d6e69f13f`, with the changes in this PR. Node 24.18.0, pnpm 12.4.2.
- Viceroy 0.22.0 SHA-256 `f36b911a9ffd2c85816d62f5a56d347e40530f9b62cbeaa9bac128bc2eeb1c32`.
- Test Wasm SHA-256 `42038f81b2442cca30d5cece3c0e93e9767178441469de596d9478fbe14bffe3`.
- Original spike ZIP SHA-256 `f873a2fe1ff64f6d0de78e4251a275a25b7673a085c1eb80bbbdfd7704ab20f1`.

## Local wait and recovery

The [local origin](../../../wasm/test/provider/assert-fastly-returning-waits.cjs)
holds the first request's authorization response. After 550 ms a second
request acquires the same key and reaches the origin. The origin releases
authorization immediately and delays the leader's value by another 750 ms.
The first request now waits with less time remaining than the leader. All
five races produced one origin value read, one successful leader, a 504 for
the waiter and a warm hit. Times below are client elapsed milliseconds. They
include authorization, scheduling and local HTTP overhead. They do not isolate
time spent inside the host call.

| Run | Leader 200 | Waiter 504 | Waiter overrun | Separate expired leader 504 |
| --- | ---: | ---: | ---: | ---: |
| 1 | 774 | 1326 | 326 | 1004 |
| 2 | 763 | 1322 | 322 | 1004 |
| 3 | 755 | 1307 | 307 | 1014 |
| 4 | 774 | 1326 | 326 | 1017 |
| 5 | 774 | 1327 | 327 | 1016 |

Each run also exercised two independent keys. An origin response delayed by
1,250 ms timed out. A fresh request then filled and the next hit. A deliberate
Wasm trap with an outstanding claim produced a Viceroy 500. A fresh request
again filled successfully and the next hit. This proves local progress after
termination, without implying that a guest finalizer ran or that the guest
sent the 500. It does not establish a host reclamation guarantee.

## Deterministic checks

The [injected host](../../../wasm/test/provider/assert-fastly-returning-injection.cjs)
checks exact call order for the 16 spike controls and 29 additional cases.
It requires one downstream send on normal completion, no duplicate close or
cancel, bounded partial writes, and no send from a trapped or interrupted
guest. Interruption after acquiring a writer and a trap while holding a
claim both skip normal disposal. These instances are discarded. The mock
does not simulate host reclamation.

The prior spike canceled after failed insert. The new contract closes the
handle once without another mutation when dispatch may have succeeded.
Failures before dispatch can relinquish a known obligation. Confirmed writer
completion followed by a failed cache close reports a committed outcome.
Cleanup failures set a separate bit even when the primary error is preserved.
Checks also cover copied or wrong-key rights, replay of an accepted ticket,
late completion at host boundaries and fresh-request recovery.

The eight negative controls cover the stock terminal-only target, unknown
service, wrong target, ambiguous contribution, grouped call, changed source,
wrong Wasm signature and omitted imports. The old reader rejects the new
service at admission and unknown fields on the full contribution. Final
binary checks rebuild the competing import policy before auditing real bytes.

## Reproduction

From a built checkout, run the following command. The regular
`fastly-lifecycle` test includes the same checks. Without an explicit
Viceroy binary the injected tests run and the local replay is skipped.

```sh
PULSE_VICEROY_BIN=/absolute/path/to/viceroy node wasm/test/provider/assert-fastly-returning-faults.cjs
```

To check the historical reader in a full clone, extract only its two pinned
source files. The current test still exercises the terminal-only target in
shallow checkouts.

```sh
set -e
old=$(mktemp -d)
base=4609fbac84d61677e61a57b7ff58bd6c023507cb
mkdir "$old/provider"
git show "$base:wasm/packages/contracts/src/provider/host-extension.js" > "$old/provider/host-extension.js"
git show "$base:wasm/packages/contracts/src/sha256.js" > "$old/sha256.js"
node -e 'require("./wasm/test/provider/assert-fastly-returning-faults.cjs").main(require(process.argv[1])).catch(e => { console.error(e); process.exitCode = 1 })' "$old/provider/host-extension.js"
```
