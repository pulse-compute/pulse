# CACHE-05B · Cache release review

**Hold release.** The installed and local checks passed. The paired run reached IAD and LHR on Fastly's live QA network. The external fixture passed 170 of 180 trials. Four application timing trials and six probe trials missed required outcomes. See [live qualification](#live-qualification) for the measured failures and disposition.

| Evidence | Observed result |
| --- | --- |
| Installed candidate | All 20 tarballs and all 15 Wasm files matched the BOUND-04B bundle. Both installed consumers passed their source and package checks. |
| CLI and import policy | The wrong grant was rejected. Exact signature and import audits, report replay and comparison passed. The four cache-free controls have 23,444 bytes and the same import digest. An identical ordinary plan produced identical bytes with unused declarations. |
| Bounded replay | 154 trials and 2,170 requests in each of the Viceroy and injected lanes. Both passed. The earlier DEN archive verified at both budgets. |
| CACHE-05B local | 180/180 trials with 1,028 responses. Each request had a current check. The 824 final checks and 168 content reads matched the schedule. All eight pending revocations and all 88 slow pending releases were confirmed by the probe. Peak observed wake lag was 1.404 ms. |
| Terminal regressions | All eight original terminal and control artifacts matched. The original [15 local and 15 hosted cases](../../../release/rc-h04/live/README.md) were reconciled against their own receipts. [Fresh terminal CI](https://github.com/pulse-compute/pulse/actions/runs/49930575377) passed 15 local transport cases on the review tree with matching artifacts. No new hosted terminal run is claimed. |
| Hosted cache | [The earlier DEN comparison](../bounded/hosted/matrix/README.md) passed both budgets. The new paired comparison is blocked. |

The release manifest identifies [1.0.0-beta.11 and 20 package entries](../../../../../release/pulse-release-manifest.json). Fastly is an explicit build and execution target. The installed external fixtures are outside that package list. The reviewed application uses a pinned returning grant. These observations do not establish a shipped first-party cache package, automatic discovery, a new provider default or a production support tier.

The qualification owner must resolve the failed trials and provide a fresh complete paired comparison before revisiting the decision. A release owner must separately review the intended packaging, support scope and release gates. No release seal, publication or PX rollout is included.

## Live qualification

The three attempts used separate sets of six Compute services, two guarded VCL relays and one KV store. Only the third attempt reached the measured schedule. The first two are retained separately. Each attempt used the pinned application and probe binaries. The [measurement tree](https://github.com/pulse-compute/pulse/commit/8ced9bfea5bff1d729bf087f8c77a4b9e546bc6b) added six fixed waves of unauthenticated requests ahead of readiness. The scored schedule, budgets, wait policy and required outcomes stayed fixed.

| Attempt | Direct origin checks | Application readiness |
| --- | --- | --- |
| 1 | No direct diagnostic | IAD returned 17 expected denials and 55 timeouts, with two more batches missing. |
| 2 | IAD returned 48/48 expected denials | IAD returned 54 denials and 42 timeouts. Its two complete batches were separated by failures. |
| 3 | Both sites returned 48/48 expected denials | All four roles per site reached two consecutive complete denial batches. IAD needed 15 batches and London needed eight. |

Across the six unscored waves per role, IAD returned 173 denials, 105 timeouts and ten transport failures. London returned 279 denials and nine timeouts. During the subsequent readiness gate IAD returned 163 denials and 17 timeouts. London returned 96 denials. The direct path bypasses the application. These results establish a difference between request paths, without identifying the source of the delay.

The third attempt recorded all 180 trials and 1,028 responses. All 180 admission checks succeeded on the first read. Each trial had matching driver, application and origin placement. No scored request was retried. All 100 publication and access cases passed, including wrong-scope denials, revision checks, rollback, restoration and expiry without purge. All 32 cancellation and interruption cases passed.

| POP | Budget | Application timing | Probe timing | Publication and access | Total passed | Peak wake lag |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| IAD | 2,000 ms | 7/10 | 7/10 | 25/25 | 39/45 | 0.988 ms |
| LHR | 2,000 ms | 10/10 | 10/10 | 25/25 | 45/45 | 0.842 ms |
| IAD | 1,000 ms | 10/10 | 8/10 | 25/25 | 43/45 | 1.846 ms |
| LHR | 1,000 ms | 9/10 | 9/10 | 25/25 | 43/45 | 1.066 ms |

All 16 revoked readers in the timing trials received 403 with the expected denial body. Six of eight probe trials confirmed the full overlap sequence including an allowed sibling. Six of eight slow probe bursts proved all eleven waits were released before publication. Observed wake lag stayed below 25 ms. There were 1,028 current checks, 784 final checks and 171 content reads, compared with 1,028, 824 and 168 in the local run. Two failed slow probe bursts account for the three extra reads. No protected disclosure was observed.

The two strong listings matched at 2,211 keys, comprising 180 activations and 2,031 origin events. All six Compute package identities and both relay configurations matched before and after scoring. Across the three attempts, 24 service retirements and three empty store deletions were verified. Each deleted store subsequently returned 404. Existing services, including Tick, were outside the run.

### What failed

- In IAD trial 3307, seven of eleven prompt bounded followers exhausted the wait. Three optional requests omitted the value and four required requests returned 503. In delayed trials 3337 and 3343, four followers returned hits where timeouts were expected. A hit does not prove that a follower spent the requested time waiting. The uninstrumented application does not reveal its internal wait sequence.
- In the IAD revocation probes 3428 and 3434 the revoked client returned 403. The allowed sibling released its wait and returned 503. Those two trials cannot confirm the full revocation sequence with a successful sibling.
- The IAD probe in 3314 expired on a warm read during recheck. In 7308 all eleven prompt followers timed out. In 7338 one slow follower took ownership and expired. The driver requires all eleven pending waits to be released before it signals the owner. That condition failed. The owner returned 502, and the following burst had no warm hits.
- In LHR trial 7316 the driver received 503 while checking that the prompt owner held the claim. The application returned the expected fill and hits. Without the owner signal this trial cannot prove overlapping requests.
- In LHR trial 7345 all eleven slow probe followers released their waits. The owner's trace reached the content request and expired before recording response headers. Its following burst also had no warm hits.

### Timing replay of attempt 3

The strongest predictor was how far apart two requests reached the origin. Subtract the follower's initial authorization receipt (`current`) from the owner's final authorization receipt (`verify`). A positive gap means the owner still had to finish rechecking when the follower reached authorization. A negative gap means the owner had already reached recheck. Compare this gap with the existing 150 ms cap.

| Cold readers in single-fill trials | Compared | Hits | Largest hit gap | Timeouts | Smallest timeout gap | Disagreements |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Application | 184 | 93 | 112 ms | 91 | 189 ms | 0 |
| Probe | 162 | 83 | 50 ms | 79 | 219 ms | 0 |

This comparison covers prompt, slow and revocation bursts. It excludes 16 revoked clients and all 22 followers of the two unsuccessful owners. It includes trial 7316 despite its failed overlap check. The replay reports all exclusions and preserves the original verdict. Origin clocks can differ across machines. Authorization precedes lookup and the owner still has to publish after verification. The gap is a retrospective estimate of overlap. Only guest probes measure wait behavior directly.

| Trials | Timing evidence |
| --- | --- |
| 3307, 7308 | The interval from content receipt to owner recheck receipt was 335 and 509 ms. Other prompt trials took 46–65 ms. In 7308 the guest spent 468.6 ms on the recheck round trip and 0.75 ms inserting and closing. All eleven followers timed out. |
| 3337, 3343 | The driver launched each burst's followers within 2 ms. Their initial authorization receipts spanned 763 and 678 ms. The last two in each burst hit, arriving 693–794 ms after content receipt against a 700 ms hold. |
| 3428, 3434 | The allowed sibling reached authorization 247 and 177 ms ahead of the revoked client. Successful revocation probes had at most 3 ms separation. Publication depends on the revoked client's pending handshake. Both siblings dropped their waits after about 151 ms. |
| 3314 | Warm reader 23 acquired the entry, started recheck at 528 ms and expired at 2,000 ms without a completed recheck. |
| 7316 | The driver failed to confirm the hold. The owner's initial authorization and content receipts were 596 ms apart. The followers reached authorization 29–35 ms before the content receipt. |
| 7338 | Follower 05 reached authorization 711 ms after content receipt. The 700 ms barrier required all eleven releases. The owner failed and the late follower acquired ownership and expired. |
| 7345 | The first content receipt followed initial owner authorization by 553 ms. The first barrier followed it by another 702 ms. Together they exceeded the 1,000 ms budget even though all followers dropped. |

The content receipt follows a strong activation listing. The retained records cannot divide earlier delay between that listing, scheduling and transit. For the next diagnostic, time the listing within the request and record the held and dropped marker operations. Preserve the original recheck, hold, reserve and wait rules. Keep diagnostics out of the scored schedule.

Run after verifying the retained evidence. Set RUN to the extracted local or live3 directory. The diagnostic checks the original audit against the saved report and exits 1 for a reproduced hold. The separate test checks the replay and injects controlled delays into the pinned application Wasm.

```sh
q=wasm/test/qualification/cache/review
node "$q/test-timing.cjs" "$BUNDLE" "$DIGEST" "$RUN"
node "$q/timing.cjs" "$RUN"
```

With a simulated fill at 700 ms, lookup at 549 ms timed out and lookup at 551 ms hit under both budgets. A ready hit with a recheck beyond the deadline returned 504. These tests exercise the consumer's decisions under supplied delays. The hosted source of those delays remains open.

### Disposition

Keep the application and probe results separate. The next diagnostic should measure time from the owner's content request to publication alongside the followers' authorization, lookup and release times. For the failed slow probes, preserve the owner barrier and record when the signal arrives at the origin. Repeat the affected paths on both sites with the original 150 ms cap and both budgets before a fresh full comparison. These observations do not establish a platform fault or justify changing a production timeout.

## Evidence

The paired archive is retained as `CACHE-05B-live-evidence.zip`. It includes all three attempts, redacted deployment and cleanup records, the original candidate, the local baseline, the measured schedule, trial data, timing distributions, and an offline replay. The replay compares the incremental attempts with the final responses and independently checks readiness, receipt counts, placement and verdicts.

The reproducible local bundle is retained as `CACHE-05B-evidence.zip`. It includes the installed candidate, exact digests, raw local measurements, summary, original receipt comparisons, CI receipt and focused test results. The original Pushpin attempt here failed before traffic because the workspace refused the socket operation. The independent CI run passed on matching Wasm. An earlier 172-trial development rehearsal preceded the explicit expiry tests. Its results are excluded from the final totals.

## What was tested

The product candidate is the clean merge of [BOUND-05](https://github.com/pulse-compute/pulse/pull/676) at `f7d9d65585d05dfb4c69a93d2caf193c35e17af2`. Its tree is `295f680830a184516e35b30c4ab72b3817420021`. The qualification code belongs to [PR #677](https://github.com/pulse-compute/pulse/pull/677). No public runtime, package, import grant or release metadata changed.

The 2,000 and 1,000 ms bounded applications have independent backends. Each has a separately identified phase probe. Neither the probe nor the synchronous control is the product. The 150 ms wait cap, 250 ms reserve and 25 ms wake-lag ceiling come from [BOUND-00](../../../../../docs/internal/bound-00/qualification.md). Full DEN results and earlier failures remain in the [original comparison](../bounded/hosted/matrix/README.md).

For each route and budget the driver schedules 20 timed trials and 25 publication and access checks. Two repeats of each timed case run on each of the plain and instrumented applications. The timed cases exercise prompt and delayed owners, cancellation, interruption with an independent recovery invocation and overlapping revocation. Only the instrumented application can establish the pending handshake. A denial without that handshake cannot establish overlap. The verifier checks response class, origin receipts, clock ordering, late transfers, release before publication and recovery. It retains timeouts, expected 503s and omissions as separate outcomes.

The application gets its winner from current policy. The synthetic principal and requested scope are selected by an authenticated case ID. The same publication keys are exercised on both routes. The test changes one field at a time, reopens the original, denies wrong-scope requests, changes access and winners during lookup and rejects a stale origin response before retry. This tests the fixture's treatment of policy decisions. It cannot validate an actual tenant directory.

Purge is deliberately withheld. After advancing from r1 to r2, the driver waits at least two seconds, rejects a stale link and sends untrusted r1 headers to the current reader. An authorized rollback must hit r1 with zero new content reads, then restoring r2 must hit r2. After a further 31 seconds the old 30-second entry must require a refill followed by a hit. This exercises safety while purge is delayed indefinitely and ordinary TTL retirement. It provides no purge API latency or delivery guarantee.

## Reproduce

Build the candidate on the pinned product commit with Node 24.18.0, npm 11.15.0, pnpm 12.4.2 and Linux x64 Viceroy 0.22.0. Use the [installed preparation procedure](../bounded/README.md). Keep its receipt digest separately. Timing data makes that digest run-specific. For the recorded bundle the digest is `647698c386b02b312d523a4cd28e01448d3bd12524f98714573cfd7c220c40ed`.

Run the following in the review checkout. Set BUNDLE to the candidate directory, DIGEST to its verified receipt SHA-256 and OUT to an empty directory outside both checkouts.

```sh
q=wasm/test/qualification/cache/review
node "$q/run.cjs" local "$BUNDLE" "$DIGEST" "$OUT/local"
node "$q/run.cjs" verify-local "$BUNDLE" "$DIGEST" "$OUT/local"
node "$q/assert.cjs" "$OUT/local"
python3 "$q/test-relays.py"
```

Viceroy runs the two route schedules in separate instances. Route names in a local report designate test groups only. The hosted verifier rejects local observations, a single POP, route drift and disagreement among driver runtime, application response metadata and origin runtime. The placement rejection tests use in-memory mutations, never retained as measurements.

The hosted command requires an explicitly authorized, disposable Fastly QA environment with a privately bound FASTLY_API_TOKEN. It provisions six fresh Compute services, two guarded VCL relays with shielded backends and one dedicated receipt store. The relay configuration requests IAD and London. Only observed execution identifies a POP. Relay requests use unique paths or nonces and private no-store responses. Before scoring, each route checks driver and origin placement and runs four direct denial batches. Then six waves exercise every application and probe with twelve unauthenticated requests per role. They carry no valid principal or trial ID. Every role must then pass two consecutive twelve-request denial batches within eight attempts at each location. Failed or missing batches reset the count. The runner waits for both routes to finish before scoring or cleanup. Only readiness and read-only activation checks can repeat. Scored requests are never retried.

```sh
node "$q/run.cjs" hosted "$BUNDLE" "$DIGEST" "$OUT/hosted"
node "$q/run.cjs" verify-hosted "$BUNDLE" "$DIGEST" "$OUT/hosted"
```

The operator must retain the private run directory until teardown is confirmed. If interrupted, replace `hosted` with `retire` in the first command and use the same directory. Keep configuration, service journals, helper builds and secrets out of shared evidence. Retain the redacted identity, helper digests, deployment checks, preflight, conditioning, readiness, attempts, measurements, listing digests, report and teardown receipt. Failed or incomplete runs remain separate. Offline replay checks internal consistency and never contacts Fastly. A reproduced blocked verdict prints the verdict and exits with code 1. An incomplete verification reports an error instead.
