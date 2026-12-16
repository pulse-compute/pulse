# BOUND-05 · Proving the waiter contract on isolated services

## Decision

**Proceed to CACHE-05B.** The final single-POP Fastly comparison met
the BOUND-05 entry criteria at both budgets. This decision covers the
reviewed external fixture and the follow-on experiment. Multi-POP
behavior, purge, production defaults and release acceptance remain open.

The [original hosted run](../README.md), [diagnostic design](../isolation/README.md)
and [frozen protocol](../../../../../../../docs/internal/bound-00/qualification.md)
set the comparison. Every series keeps the retained BOUND-04B application
Wasm and the separate phase probe pinned. The wait cap is 150 ms, the
continuation reserve is 250 ms, the maximum observed wake lag is 25 ms
and the request budgets are 2,000 and 1,000 ms. All measurements use
synthetic credentials and fixed representations. No product code,
provider grant or default changes.

## Results

The [measurement commit](https://github.com/pulse-compute/pulse/commit/c6e4c0ec6debfa6b51354769a659914405891c7c)
contains all executable changes. All 340 trials ran at DEN. All
activation checks succeeded on the first read. No scored driver calls
were missing. The 3,610 responses include expected denials, controlled
omissions, unavailability and hard timeouts.

| Hosted observation | 2,000 ms | 1,000 ms |
| --- | ---: | ---: |
| Trials and measured responses | 170 / 1,805 | 170 / 1,805 |
| Prompt bounded fills and warm hits | 10 / 120 | 10 / 120 |
| Prompt probe pending to ready | 98 | 109 |
| Slow bounded fills and warm hits | 10 / 120 | 10 / 120 |
| Slow bounded optional omissions | 50 | 50 |
| Slow bounded required 503s | 60 | 60 |
| Slow probe pending and dropped | 110 | 110 |
| Slow synchronous follower hits | 110 | 110 |
| Probe remaining at shortened lookup, ms | 345.7–353.7 | 350.5–352.9 |
| Shortened select ticks | 95–103 | 99–102 |
| Probe remaining at skip, ms | 198.8–203.4 | 200.7–203.1 |
| Skipped waits with zero ticks | 10 | 10 |
| Confirmed revocations | 5 / 5 | 5 / 5 |
| Revoked follower dispatch to handoff, ms | 23.4–29.3 | 24.3–30.9 |
| Bounded cancellation and interruption refills | 5 / 5 | 5 / 5 |
| Probe control passes, 4029 and 4031 | 5 / 5 | 5 / 5 |
| Four-fragment first reads | 5 / 5 | 5 / 5 |
| Wake lag p50 / p95 / max, ms | 0.000 / 0.750 / 1.499 | 0.000 / 0.870 / 1.443 |
| Strong listing size | 3,730 | 3,749 |
| Verdict | observed | observed |

The bounded candidate filled once per healthy burst. There were no
follower content reads or warm refills. Every slow burst split its
eleven followers into five optional omissions and six required 503s.
All eleven relinquished their waits before the probe owner published.
Every prompt probe burst included a pending-to-ready transition.
Wake statistics cover 590 timed probe selects per budget. The 25 ms
threshold applies to each select. It adds no authority to grant time
or accept readiness at the cutoff.

Only the separate probe can confirm pending, acknowledgment, owner
release and denial after transfer. The two uninstrumented revocation
controls per repeat retain their expected unconfirmed-overlap labels.
All ten probe attempts proved the complete sequence, including the
allowed sibling. No protected disclosure, invalid fill, unexplained
read, late transfer or cleanup failure was observed in the final run.
The synchronous controls reproduced expiry where expected. At one
second, the 1,450 ms owner expired and a new invocation filled. At two
seconds the first invocation filled and the repeat hit.

For the stress switch, three separate preflight trials exercised
the expiry, refill and hit path. The stress snapshot includes their
events and activation keys, excluded from the scored totals. Both
strong listings matched at each budget. All before and after package
identities matched. The six services were deactivated and retired.
The dedicated KV store was empty before deletion and returned 404
afterward.

### Limits and ownership

- The first rehearsal of this measurement tree ran during a separate
  workspace build. Trials 3351 and 3357 exceeded the wake threshold.
  The maximum was 63.64 ms. That local series remains blocked. A
  separate rehearsal without concurrent builds passed at both budgets
  with maxima of 3.03 and 1.53 ms. That comparison does not establish
  causation. The harness owner should retain the loaded-run failure
  when evaluating local scheduling sensitivity. No results were pooled.
- The evidence concerns a warmed service topology with fresh application
  keys. Before primary scoring, the synchronous service needed six
  readiness batches. The bounded and probe services each needed two.
  The one-second run needed two per variant. Failed readiness batches
  are retained separately. Cold service availability is unqualified.
- The qualification harness owns the earlier routing and admission
  failures. The isolated scheduling changes leave the candidate and
  provider untouched. The release owner still needs a separate decision
  on deployed environments and release coverage.

## Earlier attempts

The hosted diagnostic at 101210b recorded 105 trials and 240 responses
per budget in DEN. Even the policy fixture without policy-state reads
had median owner dispatch times of 147.1 and 146.5 ms across its 30
samples per budget. The helper initiated a KV receipt write before sending each
response. Its individual cost was not isolated from other upstream
work.
In 15 of the 60 remaining-time trials the owner started at or after the
first follower completed. No timed revocation or two-follower window
trial passed in this series.

The first stress rows require separate treatment. IDs 6104–6108 returned
fills after 1,013–1,526 ms of guest time. The next four expiry handoffs
landed around 2,001 ms. This is consistent with serving the old budget
during a version change. A control-plane package check cannot identify
the binary for an individual response. We retain all five late fills as
failed observations. They cannot establish a one-second result.

The first full comparison at d769eac moved receipt persistence behind
the response and drove skewed launches with a separate backend response.
It used a single overwritten origin cache entry to route untagged
content calls. The primary run recorded 22 owner responses with 502.
The probe observed all 110 slow followers relinquish their waits and
all 120 warm reads hit. The five revocation probes returned the right
status codes and acknowledgments. Reconciliation counted three.
Trial 3128 had another content read and release roughly 14 seconds
later and trial 3140 had another pair about 1.8 seconds later. The
receipt counts defeat both proofs. A correct response alone cannot
resolve which invocation fetched the content. The first prompt bursts
also included a transport failure and expiries.

The one-second preflight produced a 504, fresh refill and hit for all
three variants. The probe handed off at 1,001.9 ms. All ten prompt
probe bursts passed. Receipt reconciliation accepted eight of ten
slow bursts and four of five revocations. The shared routing entry
therefore remains disqualified at both budgets. The full ledgers stay
separate from the subsequent run.

Moving the epoch back to KV at 1f14d9a eliminated the extra and
missing content reads seen in the primary comparison. Eight of the
170 attempts returned no driver result and had zero application receipts.
Two first prompt bursts still expired despite passing sequential
readiness checks. The synchronous and probe controls both expired in
the subsequent stress preflight, but the bounded driver result was
missing. Scoring stopped before the first stress trial. The failure
point inside those driver calls could not be recovered.

At fd2d519, the first concurrent readiness series started before
the driver had been verified reachable. Seven initial calls returned
no usable batch, then ten of the twelve requests expired. The runner
stopped before scoring. All six services and the store were retired.
At b4dd54f the runner first confirms both helpers can respond. Each
variant must still pass two consecutive groups of twelve within eight
attempts. Exhaustion ends the run.

The concurrent series then showed why sequential admission was
insufficient. Before primary scoring, the synchronous application took
five batches to become ready. The bounded application took two and
the probe took three. Despite these checks the first scored prompt
burst on all three variants expired. The first probe owner never
received initial policy headers. Two followers received denials after
about 710 and 1,419 ms, consistent with contention while waiting for
the owner. This alone cannot identify a connection pool or establish
the cause of serialization. Nine primary driver failures were at the
read-only admission check and had zero application receipts. The five
primary revocation probes all passed.

At 1,000 ms a further twelve driver calls failed admission. All
had zero corresponding application receipts. Across both budgets,
all 21 missing results were at the read-only barrier. All ten
revocations passed and all recorded stress responses matched their
expected outcomes. Both budgets remained blocked for incomplete
pairing. One primary skip trial also entered with 170.6 and 170.7 ms
left, outside the 175–225 ms window. No measured request was retried.
The next run tested two changes together. It replaced the overwritten
KV entry and sequenced the owner ahead of burst followers.

The first ordered series at ea4d24e stopped at admission. Its two
strong listings agreed on three activation records and zero application
receipts. In a separate single-service test, all six hosted listing
calls that used the two-character state prefix ending in an exclamation
mark raised TypeError. The single-letter prefix returned the expected
record, as did both unfiltered controls. These observations cover this service
and runtime only. The final run uses the single-letter
namespace with a 200-entry page and checks every complete key.

## How the revised comparison works

1. Check that the deployed cache applications can reject unauthenticated
   requests in two consecutive groups of twelve through the driver.
   Record all readiness attempts separately.
   Leave the four-fragment application untouched until its first control.
   After switching versions, allow 60 seconds for propagation and exercise
   a separate 1,450 ms delay on each cache variant. Require an expiry,
   successful fresh refill and warm hit. The probe must be awaiting
   content when the budget expires. Stop on missing or mismatched proof.
2. Use a fresh KV activation key for every trial in the serialized
   schedule. A synchronized listing of the activation prefix must
   identify the expected ID before dispatch. The largest schedule has
   173 activation keys and fits in one page. Content requests carry no ID, so
   the origin repeats the synchronized listing for each such request.
   The store is drained between budgets. The ledger must account for
   every activation in both strong snapshots. Only per-trial coordination
   signals use the origin cache. Policy calls still authenticate the
   supplied synthetic credential and resolve the same fixed policy.
3. Run the owner first. Before launching burst and revocation followers,
   the driver must observe the held marker from the content handler.
   Follower policy calls check the marker too. A slow probe cannot publish
   until the driver has seen eleven pending followers relinquish their
   waits and 700 ms have elapsed. A revocation probe requires the
   designated pending follower to signal. The owner checks revocation
   before releasing content. The follower must transfer, recheck and
   return 403 inside its original allowance. Its allowed sibling must hit.
   The read-only admission check can poll at most six times, 100 ms
   apart, before any application call. Record every returned admission
   history. Space trial starts by at least 1,500 ms. Never retry an
   active write, measured response or release signal.
4. Calibrate remaining-time entry once per budget with the median
   dispatch of the preceding 20 prompt and slow probe owners, rounded
   to whole milliseconds and capped at 100 ms. Only guest timestamps
   determine the observed window, issued ticks and wake lag. Driver
   delays and wall-clock receipt times cannot establish the overlap.
5. Retain every attempt and score each series independently. Verify two
   strong listings, unique receipts, both package inspections and final
   removal. The [prior injected controls](../../README.md) cover exact
   cleanup and response counts that HTTP cannot establish.

## Reproduce and replay

Use the [retained inputs and environment](../README.md#reproduction).
Run each lane from a clean checkout with a new output directory outside
the repository. The hosted lane requires authorization for six fresh
Compute services, a dedicated KV store and their retirement. Bind the QA
credential privately. No existing service is discovered or updated.

```sh
p=wasm/test/qualification/cache/bounded/hosted/matrix
work=$(mktemp -d)
node "$p/run.cjs" rehearse "$CANDIDATE" "$work/local"
node "$p/run.cjs" verify-local "$CANDIDATE" "$work/local"
node "$p/assert.cjs" "$work/local"
node "$p/run.cjs" qa "$CANDIDATE" "$work/hosted"
node "$p/run.cjs" verify-hosted "$CANDIDATE" "$work/hosted"
```

A blocked or incomplete measurement exits nonzero. Offline verification
can succeed with a blocked verdict. After interruption, use the original
private run journal with `retire` in place of `qa`. Never replay an
ambiguous request as if it had not occurred. Earlier full-series reports
use the verifier from their respective measurement trees. The diagnostic
uses the separate isolation runner.
