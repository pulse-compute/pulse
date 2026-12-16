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

Set `PULSE_VICEROY_BIN` to run the local competition as well. Its backend
coordinates handler entry and owner release only. A leader stays gated
until two abandoned waiters have responded. Separate runs release the
leader shortly after the follower signals entry. Only the injected host
proves the exact transition during select. The local competition verifies
the resulting HTTP responses and subsequent warm reads.
