# Bounded cache fixture

Private Fastly Native experiment for a single lookup per invocation. The
package uses a 150 ms readiness cap and 250 ms continuation reserve. The
driver accounts for dispatch against that allowance. Acquiring the result,
reading bytes and cleanup can still block. These values are test inputs.

Only a `miss` grants a one-use obligation to fill or cancel for the same
key. A waiter may inherit that obligation after the previous owner cancels.
A `timeout` or `skipped` result carries no claim. A pending waiter releases
only its own handle. An error or bypass also confers no write authority.
Normal disposal cancels and closes an outstanding claim. Traps may prevent
disposal. Never retry an uncertain mutation.

Run `node wasm/test/provider/assert-fastly-returning-bounded-cache.cjs`
from the repository root or select the `fastly-lifecycle` suite.
The test uses `create.cjs` to assemble
`@outside/bounded-cache-fixture` alongside the original synchronous control.
It type-checks and compiles both example handlers. For this fixed public
revision, `optional.ts` omits the highlight on skip or timeout and
`required.ts` returns 503. Only the claim holder can publish the prepared
bytes. Both examples check hit contents. Neither reads a fallback origin.

For the separately granted observed build, see the
[BOUND-04A operator guide](../../qualification/cache/operators/README.md).
It covers direct readiness counters, application response choices,
emergency bypass and a prepared-only rollback.

Set `PULSE_VICEROY_BIN` to run the local competition as well. Its backend
coordinates handler entry and owner release only. A leader stays gated
until two abandoned waiters have responded. Separate runs release the
leader shortly after the follower signals entry. Only the injected host
proves the exact transition during select. The local competition verifies
the resulting HTTP responses and subsequent warm reads.

## BOUND-03B failure proof

The same command builds an additional fault-only handler. Its lifecycle
hook counts accepted deliveries, attempts a duplicate settlement or traps
after ownership transfer. No published package or ordinary handler carries
that instrumentation. The test asserts the ordered host calls, body bytes,
cleanup flag and downstream sends on each observable path.

- With a 150 ms cutoff, a ready signal one nanosecond early can acquire.
  At the cutoff or one nanosecond late the waiter closes once. Even if the
  prior owner just cancelled, this waiter cannot insert or cancel.
- A failed wait followed by a failed close keeps the lookup error and sets
  the cleanup flag. A failed close after a soft timeout makes the result an
  error. Once a write has an unknown outcome the caller cannot retry it.
- Replaying an accepted timeout or owner result triggers state error 1007
  at stage 171. The driver sends one 500. An outstanding claim is cancelled
  and closed once. Hard expiry instead fences late application delivery
  and uses the protected 504 response.
- With readiness fixed at 30 ms, adding 300 ms to acquisition, the first
  read, the write or writer close independently ends at 330 ms on the
  injected clock. The original 2,000 ms request budget still applies.
  A call that advances the clock by 2,000 ms can cross that deadline before
  control returns. A partial writer is abandoned and a reader is closed.
  These are simulated stalls. The readiness cap cannot interrupt those
  synchronous calls or promise an end-to-end latency bound.

In the injected trap case the guest sends nothing and makes no observed
cleanup calls. With Viceroy 0.22.0 the launcher returns 500. A fresh request
for the same key fills and the next reads the expected bytes. This shows
local recovery only. Host reclamation timing and hosted behavior remain
unverified.
