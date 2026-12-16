# BOUND-05 · Hosted bounded returning operations

**The [final hosted comparison](matrix/README.md) cleared the
BOUND-05 entry gate for CACHE-05B.** This page retains the original
blocked result and its evidence.

In the original series, at 2,000 ms the bounded build let slow
followers stop waiting while ten owners published and every warm reader
hit. At 1,000 ms all ten designated owners on that build expired. A
shorter wait helps a caller decide how to respond. It cannot guarantee
the value will be ready on the next request.

## What ran

The [frozen protocol](../../../../../../docs/internal/bound-00/qualification.md)
sets the gates. Both budgets ran on six fresh Compute services in the
authorized QA account, with one dedicated synthetic KV store. The
measurement [source](https://github.com/pulse-compute/pulse/commit/2f1425579bd1c35712b1f7a040b28283ce25222c)
matches the private execution tree e8811bdd64bd21aef3d222ce8c0a1037b8b82cdd.
The evaluator in this directory replays the same ledgers with added
placement, timing, receipt and package checks.

The retained BOUND-04B receipt is pinned in build.cjs. Sync, bounded
and four-fragment Wasm ran unchanged. Each budget also ran a separately
hashed probe built from the bounded source. An independent rehearsal
produced the same two probe hashes. Origin and driver versions stayed
fixed across budgets. One warm-up prompt probe used a separate key and
was drained before measurement. No failed trial was replaced.

## Follower outcomes

All times below are driver HTTP p50 / p95 in ms across **all** outcomes.
Each row covers 110 cold followers, ten designated owners and 120 repeat
requests. The 40 and 700 ms delays are in addition to authorization,
chaining, synchronization and content processing. Results are specific
to this fixture and placement. Faster omissions and controlled errors
carry no protected content.

| Budget | Delay | Build | Follower ms | Hits | Omitted | Busy | Denied | 504 | Owner fills | Warm hits |
| ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2,000 | 40 | Sync | 896 / 2,620 | 98 | 0 | 0 | 3 | 9 | 9 | 119 |
| 2,000 | 40 | Bounded | 910 / 2,552 | 99 | 0 | 0 | 2 | 9 | 9 | 111 |
| 2,000 | 700 | Sync | 1,556 / 1,791 | 98 | 0 | 0 | 12 | 0 | 10 | 120 |
| 2,000 | 700 | Bounded | 824 / 907 | 0 | 50 | 59 | 1 | 0 | 10 | 120 |
| 1,000 | 40 | Sync | 932 / 1,007 | 75 | 0 | 0 | 2 | 33 | 9 | 119 |
| 1,000 | 40 | Bounded | 865 / 914 | 69 | 19 | 22 | 0 | 0 | 10 | 120 |
| 1,000 | 700 | Sync | 1,009 / 1,021 | 0 | 0 | 0 | 1 | 108 | 0 | 110 |
| 1,000 | 700 | Bounded | 754 / 756 | 0 | 50 | 59 | 1 | 0 | 0 | 0 |

The primary bounded slow bursts had one read per group. All 50 optional
followers omitted the value. Of 60 required followers, 59 returned a
controlled 503 and one returned 403. Nine of ten groups matched every
expected response. In stress, a fresh fill during the repeat cannot
count as a warm hit. The stress synchronous slow group also had one
follower fill. None of these results implies a production budget.

## Where the evidence stops

- **Lookup timing.** The 473 primary lookup selects had p50 / p95 /
  maximum wake lag of 0 / 0.77 / 2.00 ms. For 402 stress selects the
  corresponding figures were 0 / 0.91 / 2.28 ms. The gate is 25 ms.
  No extra time is granted for accepting readiness or delivering a
  continuation. A successful select does not cover later I/O.
- **Prompt and slow contention.** At 2,000 ms nine prompt probe bursts
  observed a pending follower acquire a hit. Three met every response
  check. Only five slow bursts proved all eleven pending releases
  before publication. At 1,000 ms none of the slow probe
  bursts had a healthy owner. The bounded application and
  instrumented probe saw different rates of early denial. Never
  transfer an individual probe timing to an uninstrumented response.
- **Remaining budget.** All 40 probe followers across both budgets and both
  target windows reached 504 before lookup dispatch. The programmed policy sleep
  did not account for the extra hosted work. These trials cannot
  establish the 75–125 ms shortened allowance or zero-call skip.
- **4028.** Zero of ten probe trials confirmed the entire chain.
  At 2,000 ms, four followers observed pending and signaled the origin.
  All four exhausted the signal allowance. The fifth never reached
  lookup. At 1,000 ms all five probe leaders expired. An origin
  acknowledgment receipt alone cannot prove that the follower
  received it before cutoff. No designated denied reader received
  protected bytes in the measured responses.
- **Cancellation and interruption.** All 30 forced interruptions expired.
  Every fresh recovery filled and every repeat hit. For cancellation
  15 of 15 primary owners and 12 of 15 stress owners returned the
  expected denial. The other three expired. All 30 subsequent retries
  filled and all repeats hit. Recovery cannot establish that those
  three cancellations ran.
- **1001 and 4029.** All ten four-fragment first requests returned
  exact content. All 30 owners delayed 1,450 ms expired, including
  the 15 with a 2,000 ms budget. For the primary delayed-owner
  control, all five probes acquired and delivered the lookup result
  by 336 ms. The expiries happened later. Each fresh recovery performed
  a second read and the repeat hit.
- **4031.** At 2,000 ms every synchronous follower expired
  (2,086 / 2,202 ms). Every unchanged bounded follower returned
  controlled 503 (1,064 / 1,143 ms) with one owner read and a warm hit.
  One separate probe observed immediate readiness, two reads and a
  follower 504. That trial cannot establish contention. In stress every
  designated owner expired. All five synchronous followers expired and all five
  bounded followers skipped the wait and returned controlled 503.
  The five probe followers had 97–192 ms left. This supports the skip
  mechanism but cannot replace the predeclared limited-time trials.

All 340 hosted trials (3,610 requests) reported DEN placement.
Two strong listings per budget matched on 3,601 and 3,170 keys,
including 3,416 and 2,992 receipt events. The before/after service,
version, package and Wasm identities matched. All six new services
were deactivated and deleted. The dedicated KV store was verified
empty and its final lookup returned 404.

Viceroy completed both 170-trial schedules, including
five confirmed probe revocations per budget. The local memory-backed
policy service omits hosted KV and network costs.

**Original disposition.** The qualification harness owner should isolate
coordination from the timed authorization path, calibrate remaining
time against guest entry and establish a revocation barrier that fits
the original allowance. Preserve this negative series. The provider
owner should investigate any remaining expiry after acquisition with
separate content and recheck timings. Nothing here authorizes a cache
module in core, a real PX fixture, a budget default or a release.

See the [follow-up experiment](isolation/README.md) for separate owner timings,
calibrated windows and the local latency simulation.

## Reproduction

Use Node 24, the frozen workspace dependencies, Python 3 and Viceroy
0.22.0. Use a clean checkout. Supply the retained BOUND-04B **candidate**
directory including the terminal bundle. The verifier checks the pinned
receipt, original package and Wasm hashes, all installed schedules and the
injected accounting controls before building either helper. A fresh rebuild
produces a different receipt and needs its own qualification series.

```sh
p=wasm/test/qualification/cache/bounded/hosted
node "$p/assert.cjs"
export PULSE_VICEROY_BIN=/absolute/path/to/viceroy
work=$(mktemp -d)
node "$p/qualify.cjs" rehearse "$CANDIDATE" "$work/local"
node "$p/verify.cjs" local "$work/local" "$CANDIDATE"
```

Only use `qa` on an explicitly authorized isolated account. Bind
`FASTLY_API_TOKEN` through a protected environment. The command creates
six fresh Compute services and one dedicated KV store. It activates,
measures, switches only the four application services to version 2,
drains the store between budgets and retires the run in a finally block.
It neither discovers nor updates existing resources. The controller uses
the CACHE-04B naming convention and maps simple, transaction, prepared
and live to sync, bounded, probe and four-fragment control respectively.

```sh
node "$p/qualify.cjs" qa "$CANDIDATE" "$work/hosted"
node "$p/verify.cjs" hosted "$work/hosted" "$CANDIDATE"
```

`measure` starts the same sequence on an already staged version 1 run
with deployment checks complete and no recorded attempts. It requires
the matching private configuration and ownership journal. Never retry
an ambiguous measurement. After interruption, use the same protected
environment and private run directory to finish cleanup.

```sh
node "$p/qualify.cjs" retire "$CANDIDATE" "$work/hosted"
```

The runner exits nonzero on a blocked gate or incomplete qualification.
The offline verifier checks the integrity of a **completed** run and
prints each budget's verdict. A verified blocked result remains blocked.
Only export the identity, attempt ledgers, sanitized receipts, reports,
before/after package records, snapshot summaries and teardown. Keep the
journal, helper binaries, raw keys, generated sources and private
configuration in the isolated workspace.

## Evidence rules

- Each budget schedules 170 trials and 1,805 requests. A driver sends
  one group at a time, with a fresh key for each variant. Ten bursts at
  each delay start one designated owner and eleven followers. The
  authorization service gates followers on the content request. It
  polls at most 32 times with 10 ms sleeps. A missed gate can yield
  denial before lookup. The first five followers are optional and the
  other six are required. All twelve subsequent requests must hit.
- For a slow probe, the driver records release only after seeing all
  eleven pending-to-drop results. The owner checks that marker before
  publishing. For 4028 only a designated probe follower that observed
  pending can request revocation. Policy checks the held claim marker
  and records revocation before acknowledging it. The owner must observe
  that marker before release. The follower must acquire, recheck and
  return 403 within the original allowance, with a permitted sibling
  hit. A bare 403 or busy response establishes no such overlap.
- The separate probe adds a readiness observation, clock samples and
  one bounded acknowledgment on 4028. Its cost includes helper traffic.
  Probe-minus-bounded HTTP percentile differences include network and
  scheduling variation. The two original builds have no guest markers.
  Each comparison requires one verified site across the driver, replies,
  origin events and paired variants. Failed comparisons stay in the ledger.
- Probe vectors contain dispatch, observed, ready flag, select decision,
  granted whole milliseconds, wake, release, ownership (1 drop, 2 acquire),
  settlement, delivery, handoff, acknowledgment and cleanup-failure flag.
  Times are monotonic nanoseconds since guest entry. A missing time is
  -1. HTTP durations are driver milliseconds and include service chaining.
  Receipt clocks cannot order work across machines. Wake lag uses the
  actual lookup select return minus the fixed cutoff, floored at zero.
  The auxiliary acknowledgment select is separate from lookup timing.
- Compare status, marker, bytes and policy receipts per invocation.
  A 200 omission never counts as content. An early denial never proves
  revalidation. The receipt list includes hashed event identities and
  excludes state keys. Strong snapshot hashes cover both sets of keys
  before removal. HTTP cannot prove exact cleanup and downstream send
  counts. Those checks remain in the pinned injected BOUND-04B evidence.
  The test fixture supplies cache behavior outside the Pulse product.
