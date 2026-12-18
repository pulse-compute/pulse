# BOUND-00 · Baseline and qualification plan

## What reproduced on the pinned base

The [receipt](baseline.json) identifies source, toolchain, regression reports
and Wasm. All measurements below are local Viceroy HTTP client times in ms.
No hosted candidate ran in BOUND-00.

### Original 1,000 ms race

The [unchanged harness](../../../wasm/test/provider/assert-fastly-returning-waits.cjs)
starts A and holds its first policy response. After that response is waiting,
the harness sleeps 550 ms and launches B. B owns the key by the time it requests
content. The origin releases A's policy reply and delays B's value by 750 ms.
A now waits behind B with less than 450 ms of its own budget left.

| Event | Time or observation |
| --- | --- |
| A starts | Client zero. A gets one guest deadline at admission. |
| B starts | At least 550 ms after A starts. B gets its own full budget. |
| A reaches its deadline | 1,000 ms after A's guest entry. Pulse cannot interrupt this synchronous wait. |
| B publishes | 200 in 767 ms from B's client start. One content read for the race. |
| A returns | 504 in 1,323 ms from A's client start, 323 ms over nominal. |
| Subsequent reader | 200 in 2 ms, with no second origin read. |

The delays are programmed offsets, not measured guest timestamps. This
harness scales them with the request budget. Raising that budget alone also
lengthens the artificial work. The independent late probe below uses fixed
delays and a separate origin barrier.

### Fixed 2,000 ms replay

Two earlier requests wait at a gate until a later owner reaches the origin.
Both releases share the same gate. The paired values are **optional / required**
client durations. Each row ran once per variant. The first schedule ran twice.

| Prior delay | Owner delay | Existing synchronous, both 504 | Disposable bounded, 200 omitted / 503 busy |
| ---: | ---: | ---: | ---: |
| 1,100 | 1,500 | 2,755 / 2,751 | 1,292 / 1,285 |
| 1,100 | 1,500 | 2,625 / 2,628 | 1,367 / 1,367 |
| 1,650 | 700 | 2,373 / 2,373 | 1,757 / 1,756 |
| 1,800 | 700 | 2,520 / 2,519 | 1,815 / 1,815 |

Every owner filled once. Every subsequent reader hit. The prototype patches
only its test process and private fixture. Its rounded remaining-time helper
predates the stricter floor rule in BOUND-00. It demonstrates the tradeoff between
waiting for content and continuing without it. It does not implement the
proposed contract in the checked-in driver. These measurements neither
isolate select duration nor establish production thresholds.

## Reproduce the baseline

Use a clean checkout of the receipt's source revision, a restored frozen
workspace and the pinned Linux Viceroy binary. Run the decision examples on
the BOUND-00 branch. Run the two registry selections below on the baseline
revision, keeping the reports outside the checkout. Confirm exit status,
terminal report state, full task coverage and cleanup.

```sh
node docs/internal/bound-00/vectors.cjs
```

```sh
export PULSE_VICEROY_BIN=/absolute/path/to/viceroy
out=$(mktemp -d)
node wasm/scripts/run-wasm-tests.cjs --task fastly-lifecycle --task lifecycle-contract --task native-lifecycle --task lifecycle-foundation --report "$out/lifecycle.json"
node wasm/scripts/run-wasm-tests.cjs --task cli-report-host-extensions --task fastly-router-terminal --task terminal-qualification-contract --task config-secrets-kv-redaction --task grip-terminal --report "$out/controls.json"
```

The original race runs inside fastly-lifecycle. For the supplementary
comparison, verify the retained external archive
`Pulse-2000ms-and-bounded-waits.zip` and its `late-probe.cjs` against the
receipt. Extract the trusted probe outside the checkout. Run from the
baseline repository root with EXTRACTED set to that directory.

```sh
node "$EXTRACTED/late-probe.cjs" sync "$out/late-sync.json"
node "$EXTRACTED/late-probe.cjs" bounded "$out/late-bounded.json"
```

Compare Wasm hashes and outcomes. Elapsed values and dated report hashes
will vary. The archive's previous hosted run used only synchronous builds.

## Frozen BOUND-05 protocol

Use the BOUND-04B packed binaries on isolated, authorized QA services.
Compare stock synchronous and opt-in bounded variants. Run **both** at
2,000 ms primary and 1,000 ms stress. Hold policy, representation, origin
delays and key layout constant across variants. Alternate variant order
and use fresh keys. Keep the 150 ms cap and 250 ms reserve fixed. Record
any changed configuration as a new series. These are experimental gates
chosen in advance, not service defaults.

| Schedule | Minimum per variant per budget | Required observations |
| --- | ---: | --- |
| Prompt and slow publication | 10 cold bursts of 12 per delay (40 and 700 ms), each followed by 12 warm reads | One owner and eleven followers per cold burst. One content read per healthy burst, zero on warm repeat. All warm and ready results byte-exact and authorized. |
| Optional and required waits | In each slow burst, assign five optional and six required followers behind a designated owner | Hold publication until pending status is confirmed. On a proved soft timeout the optional path omits the value and the required path fails closed. No follower origin fallback. |
| Limited remaining time | 5 trials each at 350 and 200 ms remaining, two followers per owner | Use the guest clock to classify available time. Demonstrate a shortened wait and a skipped wait respectively. Preserve the original deadline. |
| Cancellation and recovery | 5 trials each of owner cancellation and forced interruption, with a retry and a warm read | Cancellation relinquishes once. Interruption delays content 450 ms beyond the request budget. No uncertain mutation retry by the same invocation. A fresh request can fill and the next hits. |
| Revocation during contention (4028) | 5 confirmed overlaps with a healthy leader and required follower | Require denial after revocation. A generic busy response, an early denial or unproved overlap cannot establish this case. |
| Historical controls | 5 independent starts each for 1001, 4029 and 4031 | Replay the four-fragment first request, 1,450 ms delayed owner and 455 ms launch skew with 550 ms policy and 750 ms origin delays. Record status, bytes, recovery and policy receipts separately. |

For both delays, establish the owner before releasing followers. In each
prompt burst require at least one confirmed pending-to-ready transition
inside the allowance. Require the correct bytes for every such transition.
In each slow bounded burst require all eleven followers to enter pending
with the full cap available and to relinquish their waits before the owner
finishes. Require one successful fill and all twelve subsequent warm hits.
For the limited-time trials target remaining time within ±25 ms at entry.
This gives 75–125 ms for the shortened case and zero for the skipped case.

Record owner expiry, missed overlap and every timeout, including controls.
Do not count an omission as a hit or a required failure as successful content.
The synchronous control establishes the comparison and can reproduce late
504s. Only the bounded variant must satisfy the wait-specific gates.

### Timing and proof rules

1. Record monotonic guest deltas at dispatch, pending observation, select
   entry and return, release or transfer, settlement and handoff. Record
   external HTTP duration separately. No positive tolerance applies to
   granting time, accepting readiness at the cutoff or resuming at D.
2. For the bounded candidate, every issued select must fit the remaining
   whole ticks. Allow **25 ms maximum observed wake lag** beyond the fixed
   cutoff for scheduling and measurement, evaluated per timed wait. This is
   an engineering acceptance threshold, never extra execution authority.
   Record maximum and nearest-rank p50/p95. Any larger lag fails this gate.
   A skipped wait must issue zero blocking calls. A soft result must reach
   a live continuation before D. Record hard expiries and post-ready stalls
   independently. HTTP duration alone cannot establish the select bound.
3. Prove overlap by a barrier or a causally ordered event chain for the same
   synthetic key and invocation. Owner holds the claim, follower observes
   pending, policy revocation is acknowledged, owner publishes, follower
   rechecks current authority and returns 403 without protected bytes.
   Complete the sequence inside the follower's allowance. If network timing
   prevents it, report inconclusive. Driver offsets and cross-host receipt
   times alone are insufficient. Include an allowed sibling control.
4. Keep a ledger of every attempt. Separate mixed or unverified POPs,
   transport errors, missing markers and instrumentation costs. Never silently
   replace a failed trial. Missing required samples or unprovable order means
   inconclusive. Pin candidate and probe hashes separately. Reconcile both
   strong receipt snapshots, expected outcomes, read and policy counts,
   before/after package identity and teardown. Keep raw keys, claims,
   handles, credentials and private URLs out of reports.
5. Pass only when every required bounded scenario is established, every
   managed fence is respected, and there are no protected disclosures,
   invalid fills, duplicate mutations or responses, or unexplained lost
   resources. Use injected evidence for exact cleanup and send counts when
   HTTP cannot prove them. Give unrelated control failures an owner and
   written disposition. A failure or inconclusive required gate blocks
   CACHE-05B. Multi-POP and release readiness remain separate decisions.
