# BOUND-05 follow-up · Where the request budget goes

**This diagnostic alone could not qualify CACHE-05B.** See the
[final hosted comparison](../matrix/README.md) for the decision
and subsequent measurements. Extra state calls alone reproduced both
owner expiry patterns under controlled local delays. The local model
cannot identify which hosted service contributed that time. The [original series](../README.md)
and [frozen gates](../../../../../../../docs/internal/bound-00/qualification.md)
continue to stand.

## What changed in the experiment

Only the private probe adds nine timestamps to the existing guest trace.
The original BOUND-04B synchronous and bounded Wasm files are unchanged.
The 150 ms cap, 250 ms reserve, 25 ms maximum wake lag and both request
budgets are fixed. The declaration of each trial comes from
[plan.mjs](plan.mjs). Each budget includes 105 trials and 240 requests.

- **60 single-owner trials.** Five repetitions at 40, 700 and 1,450 ms
  in four configurations. Every content fetch still reads the active
  trial once. The policy factor adds one active-trial read to initial
  authorization and another to the recheck. The coordination factor
  adds a read and write of the held marker. Without the extra policy
  reads, the authenticated synthetic trial ID resolves the same policy
  from a fixed in-memory schedule. The application always checks policy,
  winner and bytes before a successful fill. There are no waiting peers
  in these trials.
- **30 remaining-time trials.** Ten per application or probe, split
  evenly between the two targets. The policy helper subtracts the
  median dispatch cost from the 30 preceding probe requests using
  the fixed policy, rounded to ms and capped at 100 ms. It subtracts
  time already spent coordinating. The driver starts the owner 275 ms
  before the target. These offsets only schedule the trial. The guest
  must actually reach lookup within ±25 ms of the requested window.
- **15 revocation trials.** Five per variant. The separate probe alone
  can prove the ordering. The origin holds content until the designated
  pending follower signals. The origin records revocation before it
  acknowledges the signal. Publication requires observing revocation.
  A passing probe needs acknowledgment, transfer, a fresh policy
  denial, a 403 with no protected content, and an allowed sibling hit.
  The original cutoff still applies. Both unchanged applications
  provide response controls without guest timing.

The isolated origin uses short-lived, per-trial SimpleCache markers
for coordination in the remaining-time and revocation scenarios.
Each run has a fresh origin service. Missing or evicted markers cannot
authorize a denied reader. The hosted driver keeps the active trial in
the dedicated KV store and the origin records hashed event identities
for offline checks. Service-local marker visibility is itself under
test. The local protocol uses a Set for markers. A separate smoke test
runs both compiled JavaScript helpers and the Native probe in Viceroy.

## Local results

The [measurement tree](https://github.com/pulse-compute/pulse/commit/1675c49172534f565ad0ba947bf299d55c2ef80c)
is 92e589332cbda7a8a9cf6850709a61205e0330c9. The normal Viceroy
rehearsal and an independent latency simulation each ran 210 trials
and 480 requests. Every cell below contains five single-owner trials.
The 140 ms delay is a sensitivity test for each awaited origin state
operation. It does not estimate a Fastly KV service time.

| Budget and content delay | Extra state calls | Normal fills | Simulated fills | Last phase on simulated expiry |
| --- | --- | ---: | ---: | --- |
| 2,000 ms · 1,450 ms | Neither | 5 | 5 | — |
| 2,000 ms · 1,450 ms | Policy only | 5 | 5 | — |
| 2,000 ms · 1,450 ms | Coordination only | 5 | 5 | — |
| 2,000 ms · 1,450 ms | Both | 5 | 0 | 5 awaiting content headers |
| 1,000 ms · 700 ms | Neither | 5 | 5 | — |
| 1,000 ms · 700 ms | Policy only | 5 | 0 | 4 rechecking policy, 1 awaiting content headers |
| 1,000 ms · 700 ms | Coordination only | 5 | 0 | 5 awaiting content headers |
| 1,000 ms · 700 ms | Both | 5 | 0 | 5 awaiting content headers |

At 2,000 ms with 700 ms of content delay, median time to content
headers was 842 ms with fixed policy and no coordination. Enabling
coordination moved that to 1,123 ms. In the cell with both costs,
initial authorization and recheck each took about 142 ms. These
medians cover completed phases only. The five 1,450 ms delays in
each 1,000 ms cell intentionally exceed the budget. All expired as
expected in both runs. All 40 ms controls filled.

The normal rehearsal met the two target windows for all 40 probe
followers and proved 10/10 probe revocations. In the simulation, trial
2178 reached lookup with 115 and 110 ms left against the 200 ±25 ms
target. Both callers skipped, but the trial remains inconclusive.
The other 19 window trials and all 10 revocation probes passed.
Both simulated budgets remain blocked. The compiled helper smoke
test passed all eight checks with a pre-seeded active trial per
Viceroy origin. It checks the protocol across three local services.
It cannot establish hosted placement, replication or receipt durability.

## Interpreting the receipts

The extra `phases` array reports monotonic nanoseconds from guest entry.
Positions in order are initial policy start and headers, content start
and headers, body consumed, recheck start and headers, insert start
and claim close. A missing timestamp is -1. A 504 awaiting headers
does not identify which upstream component delayed the response.
The report includes the number of completed samples per phase. A
missing end never contributes a zero to a latency percentile.
HTTP timings, guest spans and origin events have separate clocks.

## Run and replay

Use a clean checkout with the [original prerequisites](../README.md#reproduction)
and the retained BOUND-04B candidate directory. Run from the repository
root. Each measurement requires a fresh output directory. The model
uses the verified probe produced by the rehearsal.

```sh
p=wasm/test/qualification/cache/bounded/hosted/isolation
work=$(mktemp -d)
node "$p/run.cjs" rehearse "$CANDIDATE" "$work/local"
node "$p/assert.cjs" "$work/local"
node "$p/run.cjs" verify-local "$CANDIDATE" "$work/local"
node "$p/bridge.cjs" "$CANDIDATE" "$work/helpers"
node "$p/model.cjs" run "$CANDIDATE" "$work/local" "$work/injected"
node "$p/model.cjs" verify "$CANDIDATE" "$work/injected"
```

The latency model and offline verifiers check evidence integrity and
print the verdict. A blocked experiment can replay successfully.
The model has no hosted mode. The hosted experiment requires separate
authorization for an isolated QA lifecycle, a protected credential
binding and the [original cleanup controls](../README.md#reproduction).
It uses six fresh services and one dedicated KV store. The historical
four-fragment control is deployed for topology compatibility and receives
no measured requests in this focused series. Keep only the sanitized
ledger, reports, receipt events, hashes and teardown evidence.

```sh
node "$p/run.cjs" qa "$CANDIDATE" "$work/hosted"
node "$p/run.cjs" verify-hosted "$CANDIDATE" "$work/hosted"
# After interruption, finish retirement using the original private journal.
node "$p/run.cjs" retire "$CANDIDATE" "$work/hosted"
```

Even a fully observed diagnostic series cannot qualify the full burst
matrix. A separate hosted comparison must still meet the original gates.
