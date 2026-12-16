# CACHE-05B · Cache release review

**Hold release.** The reviewed external fixture passed installed and local qualification. CACHE-05B requires execution at two distinct Fastly POPs. The retained DEN comparison covers one POP. The additional isolated QA deployment is awaiting authorization, so the multi-POP gate remains open. No service was created for this review.

| Evidence | Observed result |
| --- | --- |
| Installed candidate | All 20 tarballs and all 15 Wasm files matched the BOUND-04B bundle. Both installed consumers passed their source and package checks. |
| CLI and import policy | The wrong grant was rejected. Exact signature and import audits, report replay and comparison passed. The four cache-free controls have 23,444 bytes and the same import digest. An identical ordinary plan produced identical bytes with unused declarations. |
| Bounded replay | 154 trials and 2,170 requests in each of the Viceroy and injected lanes. Both passed. The earlier DEN archive verified at both budgets. |
| CACHE-05B local | 180/180 trials with 1,028 responses. Each request had a current check. The 824 final checks and 168 content reads matched the schedule. All eight pending revocations and all 88 slow pending releases were confirmed by the probe. Peak observed wake lag was 1.404 ms. |
| Terminal regressions | All eight original terminal and control artifacts matched. The original [15 local and 15 hosted cases](../../../release/rc-h04/live/README.md) were reconciled against their own receipts. [Fresh terminal CI](https://github.com/pulse-compute/pulse/actions/runs/49930575377) passed 15 local transport cases on the review tree with matching artifacts. No new hosted terminal run is claimed. |
| Hosted cache | [The earlier DEN comparison](../bounded/hosted/matrix/README.md) passed both budgets. The two route groups have been rehearsed locally. |

The release manifest identifies [1.0.0-beta.11 and 20 package entries](../../../../../release/pulse-release-manifest.json). Fastly is an explicit build and execution target. The installed external fixtures are outside that package list. The reviewed application uses a pinned returning grant. These observations do not establish a shipped first-party cache package, automatic discovery, a new provider default or a production support tier.

The qualification owner must retain a complete, independently placed hosted report and cleanup proof before revisiting the decision. A release owner must separately review the intended packaging, support scope and release gates. No release seal, publication or PX rollout is included.

## Evidence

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

The hosted command requires an explicitly authorized, disposable Fastly QA environment with a privately bound FASTLY_API_TOKEN. It provisions six fresh Compute services, two guarded VCL relays with shielded backends and one dedicated receipt store. The relay configuration requests IAD and London. Only observed execution identifies a POP. Relay requests use unique paths or nonces and private no-store responses. The driver must first pass two consecutive twelve-request denial batches for each application at each location. Only readiness and read-only activation checks can repeat. The application requests are never retried.

```sh
node "$q/run.cjs" hosted "$BUNDLE" "$DIGEST" "$OUT/hosted"
node "$q/run.cjs" verify-hosted "$BUNDLE" "$DIGEST" "$OUT/hosted"
```

The operator must retain the private run directory until teardown is confirmed. If interrupted, replace `hosted` with `retire` in the first command and use the same directory. Keep configuration, service journals, helper builds and secrets out of shared evidence. Retain the redacted identity, helper digests, deployment checks, readiness, attempts, measurements, listing digests, report and teardown receipt. Failed or incomplete runs remain separate. Offline replay checks internal consistency and never contacts Fastly.
