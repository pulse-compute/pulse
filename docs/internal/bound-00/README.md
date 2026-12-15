# BOUND-00 · Bounded returning operations

**Internal design and baseline · 15 December 2026.** This freezes the decision
rules for the next Fastly Native experiment. The [current returning contract](../../architecture/current-contracts.md#fastly-native-returning-effect-admission)
remains unchanged. No new ABI, public API, deployment or release is approved
here. See the [baseline receipt](baseline.json) and [qualification plan](qualification.md).

## Problem and scope

A synchronous host call can keep an invocation waiting past its request
deadline. The next deadline check rejects the late result. The client has
already waited. The observed owner and a later reader both made progress,
so this is evidence of blocking without a demonstrated deadlock.

Bound one readiness wait on one selectable operation. Pulse owns the clock,
the wait and delivery. A trusted external package owns the underlying resource,
its cleanup and the mapping to a closed result variant. Only the handler can
choose to omit optional work, take a load-limited fallback or fail closed.
Never omit mandatory policy or integrity checks. Waiting can still occupy
the invocation. This design does not preempt synchronous host calls, schedule
other continuations during a wait, or guarantee a client delivery time.

## Decision rule

Use the [original request budget](../../architecture/current-contracts.md#budget-and-authority).
Let D be its absolute monotonic deadline, S the operation entry sample **before**
dispatch, C the cap and R the time reserved for continuation. Validate C and R
as whole milliseconds in 0–30,000 for this experiment. Reject malformed inputs
before dispatch. Convert once to checked clock units. First rule out an expired
request or an untrustworthy clock. Compute once per operation.

```text
allowance = max(0, min(C, (D - S) - R))
cutoff    = S + allowance
```

Compare absolute times in nanoseconds. Floor the positive difference between
cutoff and the latest sample to whole milliseconds for a timed select. Never
pass zero to a blocking primitive. If the initial allowance is below one tick,
skip dispatch. If dispatch used the remaining whole ticks, skip blocking and
release any pending handle. Once a timed select reports expiration, do not
retry for the fractional tick. Repeated observations never move the cutoff.
No polling loop, automatic retry, clock reset on resume or extra cleanup time
is granted. The reserve is part of D and does not shorten unrelated operations.

At 2,000 ms with C = 150 and R = 250, starting at 1,100 ms allows 150 ms.
Starting at 1,650 ms allows 100 ms. Starting at 1,800 ms skips the wait.
These are test inputs, separate from the ordinary fetch timeout reserve.

## Settlement and ownership

Evaluate the hard fence first at entry, after dispatch, on wake, after
acquisition or cleanup, before settlement and resume, and before downstream
handoff. A failed or regressing clock, closed invocation or time at or beyond D
prevents all further application work. On a live request, an explicit host
error takes priority over a soft timeout. A ready signal at the cutoff loses
to timeout. The names below describe decisions, without assigning wire tags.

| Observation | Resource disposition | Application result |
| --- | --- | --- |
| Insufficient time before dispatch | No handle acquired. No select. | Skipped, while the request is live. |
| Pending with less than one whole tick left before cutoff | Package releases its pending handle once. No select. | Skipped. |
| Ready strictly before cutoff | The provider only borrowed the handle for selection. The package consumes it once to acquire the result. After transfer, close the acquired resource or retain the one authorized claim. | Validate and deliver the package result through the original ticket. Readiness alone confers no claim. |
| Timed select expires or readiness is observed at or after cutoff but before D | Release the pending handle once. Do not acquire, cancel a different owner's work or manufacture a miss. | Soft timeout. No late second delivery. |
| Dispatch, selection or acquisition fails | Release only resources still demonstrably owned. A failed dispatch with no handle needs no close. After uncertain transfer, record the uncertainty and never repeat the mutation. | Typed error if the live package contract permits it. Otherwise use the existing driver failure path. |
| Hard fence, including a simultaneous wake | Revoke local rights. Run permitted terminal disposal once for known ownership. Discard late results. Traps can skip disposal. | No handler resume. Use existing timeout or error authority. Never send a second response. |
| Cleanup fails | Record the sticky cleanup failure independently. Do not retry a close, restore a right or undo a commit. | Preserve any earlier error and the hard fence. A failed release cannot be reported as a clean skip or timeout. Surface a live package error when still deliverable. |

A ready decision ends the readiness wait. Subsequent result acquisition,
body work and delivery remain subject to D. If ownership changed before a
hard fence, dispose of the **new** resource only. Package tests must account
for this race separately from the readiness race. A resumed caller that was
waiting may itself become the owner after the prior owner cancels.

Use the existing site, invocation, ticket and authenticated result checks.
One accepted delivery at most. On ordinary invocation close, revoke any
remaining right before package disposal. A pending waiter, an acquired
transaction and an already dispatched write have distinct cleanup obligations.
An HTTP timeout provides no evidence of rollback.

## Protected boundaries for follow-up

| Policy boundary | Decision for BOUND-01 and BOUND-02 |
| --- | --- |
| Effect and capability model, lowerer trust | Require a reviewed, versioned opt-in with exact runtime, grant, package imports and CLI replay. Reject a selected capability that an older reader cannot realize. Demonstrate with a non-cache fixture first. |
| Provider registry, runtime target fluidity | Keep readiness imports under Fastly Native control. Preserve explicit selection, unused builds, synchronous callers and terminal backends. No fallback target. |
| Continuation runtime | Reuse the single-operation ready slot. No new scheduler, parallel placement, callbacks or response authority. |
| Public authoring API, configuration contract, package publication | Preserve existing context, explicit request duration, exports and release manifest. No global wait defaults. Cache handles, host calls and transaction semantics stay outside Pulse core. |

BOUND-01 must settle the smallest compatible admission representation. If
existing placement or authority cannot support it, record the proposed ABI
change and obtain architecture review before widening those boundaries.
The [reference vectors](vectors.cjs) exercise arithmetic and precedence only.
They cannot establish provider behavior or resource cleanup.
