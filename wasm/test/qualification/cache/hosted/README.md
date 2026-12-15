# CACHE-04B · Hosted qualification

**No-go for a real PX fixture.** The transactional fixture collapsed reads.
Cold failures, incomplete revocation evidence, an unresolved waiter deadline
and a separate timeout defect in the two uncached controls block promotion.
All application Wasm comes unchanged from CACHE-04A. Cache code remains in
private fixture packages outside Pulse core. This directory contains test
infrastructure only.

## Measured run

The source was 163ac2847148630a3ae8e2065f2cf5eb4e2b8ea1, tree
2b6c9ba512ce7e033d87ba97b70374c67a8e0468, also the tree of #663.
The receipt SHA-256 is pinned in build.cjs. Four fresh Compute services
ran version 1. An isolated synthetic origin ran version 3 and a load
generator ran version 1. The package SHA-512 and files hash matched
before and after measurement, with an independent Fastly CLI 16.1.0
hash-files check. The operator ran provisioning, probes, measurement,
receipt reconciliation and teardown in stages. The consolidated wrapper
and the added body diagnostics have not been rerun on Fastly.

The 70 primary trials had 585 responses, 22 expectation mismatches and
1,415 recorded origin operations. All delivery POPs were DEN. The driver
and observed origin events also reported DEN. Negative controls deliberately
return errors. Totals include 555 HTTP 200, eight 403, one 409, two 502 and
19 504 responses. No protected publication was observed on a negative case.
HTTP alone cannot establish the number of downstream sends.

| DEN sample | Exact 200 | Content reads | Initial checks | Rechecks | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Simple cold | 117/120 | 120 | 120 | 120 | 713 / 867 |
| Transaction cold | 108/120 | 10 | 119 | 119 | 851 / 1005 |
| Simple warm | 120/120 | 0 | 120 | 120 | 336 / 556 |
| Transaction warm | 120/120 | 0 | 120 | 120 | 333 / 399 |

Each variant ran ten fresh keys with 12 concurrent requests per key and
75 ms of origin delay. The driver repeated each group immediately. Eight
cold groups per variant were fully successful. Each healthy transaction
group had one read, 12 initial checks and 12 rechecks. Simple had three
cold 504s. In trial 4008 one transaction succeeded and the other 11
returned 504. Their rechecks arrived 905–907 ms after driver start with
a 1,000 ms guest budget. In 4011 one 403 lacked both policy receipts.
The missing events cannot establish a policy decision.

Post-publish first reads took 736 ms live, 731 prepared, 676 simple and
636 transaction, one observation each. The delayed uncached groups of 12
had p50 / p95 of 893 / 1011 ms live and 816 / 927 ms prepared. Timings
use nearest rank across all outcomes. They include service chaining,
policy and an instrumented KV origin. They cannot predict PX latency.

- In 3005 and 4005 the first request hit and the repeat refetched across
  expiry. Separate 5603 and 5608 probes waited 2.5 seconds after return
  and refetched once before a hit. The wrapper now waits after rollback.
- Winner replacement in 4026 returned 403 without receipts. A separate
  5604 probe returned 409. The follower trial 4028 timed out twice with
  two reads. Its intended overlap was unconfirmed. Three additional
  probes did not establish a healthy leader with successful denial.
- The interrupted leader in 4029 timed out. A new request in 4030
  fetched once and its repeat hit. Both clients in 4031 timed out.
  The waiter took 1,460 ms end to end. This does not isolate time inside
  a hostcall or resolve the CACHE-03B synchronous wait limitation.
- All six services were deactivated and deleted. Service details showed
  deletion timestamps and no active version. Strong listing confirmed
  the dedicated KV store empty after draining 1,749 items. Its final
  lookup returned 404. The store included probes outside the sample.

## Unexpected live responses

Only the uncached four-fragment live route returned HTTP 200 with a body
that failed the byte comparison. Trial 1005 client 00 took 1,056 ms and
had no recheck receipt. Trial 1006 clients 02 and 11 took 1,006 and
1,011 ms and had recheck receipts. The original classifier retained
only "other". A separate direct replay matched 12/12. Future drivers
record length, expected length, SHA-256 and empty/prefix/different for
unknown responses without logging content.

With the same binaries under Viceroy, delaying either a content fetch
or the final verification by 1,150 ms produced empty HTTP 200 responses
in all 12 uncached trials. Both cache variants returned 504 in all 12
delayed trials. All eight undelayed controls matched. Under an injected
clock the two uncached guests timed out and made zero downstream sends
in four of four delayed cases. Each normal control sent once. Inspect
the fetch accounting error path in the provider, where the expired
work deadline can also prevent error delivery. This is a separate
provider investigation. The hosted body lengths remain unknown.

## Reproduce

Use Node 24.18.0, the frozen workspace dependencies, Python 3 and the
retained CACHE-04A candidate directory. Use the pinned Viceroy 0.22.0
executable for local runs. Choose fresh paths outside the checkout.
Run from this directory. The deadline and send diagnostics exit nonzero
when the guest fails the intended 504 contract.

```sh
node assert.cjs
node assert.cjs "$EXTRACTED_EVIDENCE"
node qualify.cjs rehearse "$CANDIDATE" "$NEW_LOCAL_DIR"
node deadline.cjs "$CANDIDATE" "$NEW_DEADLINE_JSON"
node sends.cjs "$CANDIDATE" "$NEW_SENDS_JSON"
```

Only run the following on a disposable QA account with FASTLY_API_TOKEN
supplied by a private binding. The qa command creates six services and
one KV store. It verifies deployments, runs measurements, reads two
strong receipt snapshots and retires resources even on failed qualification.
After interruption use retire with the same private run directory.

```sh
node qualify.cjs qa "$CANDIDATE" "$NEW_QA_DIR"
node qualify.cjs retire "$CANDIDATE" "$NEW_QA_DIR"
```

Do not publish the run directory. Keep credentials, generated helpers,
domains, store keys and payloads private. Observations retain only response
classifications, placement and timing. Origin receipts contain operation,
synthetic client index, POP, millisecond timestamp and event fingerprint.
Policy calls use client indices. Content reads use the driver clock at
the group boundary, so reads close to a boundary require caution.
Mixed or unverified placement is reported separately and excluded from
paired burst metrics. The summary cannot grant promotion.
