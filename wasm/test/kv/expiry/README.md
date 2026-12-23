# Expiring KV writes

**NATIVE-06 · Node reference and Fastly Native ABI implemented · 23 December 2026**

The [contract](contract.json) tracks support by target. The NATIVE-04
[model](model.cjs) remains an independent oracle for expiry and dispatch. The [public types](../../../../packages/runtime/src/index.d.ts),
[admission boundary](../../../../packages/runtime/src/internal/conditional-kv.js)
and [Node authority](../../../../packages/provider-node/src/runtime/conditional-kv.js)
implement the portable contract. See [expiring KV writes](../../../../docs/concepts/effects-and-continuations.md#expiring-kv-writes).
The [Fastly Native implementation](../../../../packages/provider-fastly/src/build/kv-native.as.ts)
sends expiry in the same hostcall as the predicate. Hosted proof remains separate.

## Authoring decisions

| Call on a literal KV namespace | Required capability | Result |
| --- | --- | --- |
| `insertIfAbsent(key, value)` | Existing `kv.insertIfAbsent` | Existing conditional result |
| `insertIfAbsent(key, value, { ttl })` | `kv.insertIfAbsentExpiring` | Conditional result with expiry validation |
| `putExpiring(key, value, { ttl })` | `kv.putExpiring` | Same expiry result without conflict |
| `put(key, value)` | Existing `kv.put` | Existing boolean |

Use the three-argument insert for one-use claims and session creation.
Use the explicit overwrite for a revocation marker that must also be writable
when a previous marker exists. A boolean cannot distinguish a refused write
from a lost acknowledgement. Keep the ordinary put signature, wire behavior
and result intact. CAS, list, delete and read signatures stay unchanged.
There is no separate expire operation or conditional renewal in this version.

- **Unit and range.** Accept a primitive integer number of seconds from 1 to
  4,294,967,295 inclusive. This is the unsigned 32-bit representation limit,
  not a hosted retention guarantee. Never coerce, clamp, round, wrap or convert
  zero into an immortal write. Reject fractions, negative zero, non-finite
  numbers, strings and other non-numbers as `invalid-ttl`.
- **Presence.** Only omitting the third argument selects an ordinary insert.
  A supplied options value must be a plain data record with exactly one own
  enumerable data property, `ttl`. Reject missing fields, extra keys, symbols,
  arrays, inherited fields, accessors and explicit null or undefined options as
  `invalid-options`. A present field with an undefined or null **value** is
  `invalid-ttl`. No accessor evaluation. An overwrite always requires options.
- **Admission.** Lower only an exact options shape with a literal or runtime
  duration expression. Reject unsupported source forms during compilation.
  Check admitted data before conversion or provider preparation. Invalid data
  yields `not-stored` and sends nothing. Preserve the existing exact key,
  namespace, portable JSON, redaction and size limits. Snapshot the duration
  and detached value together before asynchronous work. Direct await and
  keyed parallel use the existing request-owned lifecycle.
- **Storage.** Keep the exact versioned envelope with `__pulseKv: 1` and
  `value`. The expiry is physical provider metadata. Read through
  `getVersioned`. A user field called `ttl` remains ordinary application
  data. No implicit migration of legacy records or promise of TTL preservation
  by a subsequent ordinary write. Keep ephemeral and persistent keys separate.

## Authority time, reuse and revocation

The authority installs the value, a fresh generation and its duration in
**one mutation** at acceptance. No preliminary read, delayed TTL attachment,
client timer, scheduled delete or secondary key can substitute. An absent-key
insert conflicts while any current record exists, including a null value.
Conflict preserves the original bytes, generation and deadline. A successful
overwrite starts the supplied duration from its own acceptance, even for
identical bytes. It can shorten or extend retention. It does not compute a
maximum with the previous deadline.

The Node reference uses an injected authority clock. The first observation or
mutation at `nowMs >= acceptedMs + ttl * 1000` treats that incarnation as
absent. Use checked arithmetic, no 32-bit milliseconds and no real timers.
Reclamation must cover reads, listing, deletion, predicates and any shared
views consistently. Only one contender can insert into the vacant slot.
Never reuse a generation in a reference instance. Cleanup for an old
incarnation must leave a later replacement untouched.

Hosted reclamation can lag this deadline. Fastly documents [eventual physical
deletion within 24 hours](https://www.fastly.com/documentation/reference/api/services/resources/kv-store-item/).
An elapsed duration or a negative replica read cannot establish absence.
Allow conflict while the authority retains the old item. Reuse requires a
fresh atomic insert accepted by that authority. Never delete a lingering
claim to force reuse. Keep the existing exclusion of portable generation
uniqueness across physical deletion and recreation.

Use a new identifier for each session or exchange. Enforce the application
deadline on every use, independently of physical cleanup. Never let a late
read extend authorization. A revocation writer must cover the remaining
protected lifetime on every overwrite. A fixed maximum session duration
is suitable when it covers every outstanding session. A failed or uncertain
revocation cannot be reported as successful. Keep revocation and session
keys separate. The two writes have no cross-key atomicity.

## Outcomes and provider admission

| Observation | Handler result |
| --- | --- |
| Complete confirmation of acceptance | `stored`, without a fabricated generation or deadline |
| Complete negative ADD predicate | `conflict` on the expiring insert only |
| Bad options, invalid duration, failed preparation, pre-dispatch timeout or definitive rejection | `not-stored` with the applicable bounded reason |
| Send throws, acknowledgement is lost, post-dispatch timeout, contradictory status or incomplete receipt | `unknown` with transport, timeout, unavailable or protocol reason |

The existing ten-second monotonic operation budget and shorter owning deadline
apply independently of the storage duration. Entering a primitive capable of
mutation is dispatch. An untrusted host return invalidates its output slots.
A missing-key code on ADD or an apparent conflict on unconditional overwrite
is inconclusive. Cancellation suppresses delivery and preserves dispatch
evidence without implying rollback. Never retry a mutation automatically.
Neither a later miss nor an expired record resolves an unknown outcome.

Each new effect requires its own capability. Reject a missing capability at
target selection. If an advertised binding lacks the required primitive at
preparation, return `not-stored/configuration` before dispatch. Never discard
the TTL, switch targets or fall back to ordinary writes. A narrower provider
must explicitly refuse unsupported durations.

| Target | Next evidence |
| --- | --- |
| Node Native and Node JavaScript | NATIVE-05 covers types, lowering and shared authority behavior through the runtime and conformance suites. The authority accepts an independent `kvNowMs` clock. |
| Fastly Native | The [generated Wasm checks](../../provider/assert-fastly-kv-expiry.cjs) verify the insert and completion. Keep installed and hosted results separate. |
| Fastly JavaScript | No new eligibility. Its SDK surface cannot qualify or veto another target. |

The [pinned Fastly ABI](https://github.com/fastly/js-compute-runtime/blob/7d3a3394fc13c20c89359d4257d43b8562dcbf72/runtime/fastly/host-api/fastly.h#L799-L818)
defines one 32-byte wasm32 insert config. Set mode at byte 0 to ADD (1) or
OVERWRITE (0), set the unsigned little-endian seconds at byte 16 and set
mask bit 4 (16). Leave the generation predicate, metadata, background fetch
and reserved fields clear. Stage one complete envelope and issue one insert
and its completion wait. Ordinary insert and explicit generation CAS retain
their existing masks. The vector check models bytes. It cannot establish
host behavior.

## Replay and exit

Run `node wasm/scripts/run-wasm-tests.cjs --task kv-design-contract --task kv-conditional-runtime --task kv-conditional-conformance --no-report`.
The [runtime checks](runtime.cjs) share vectors with the model.
The [consumer](consumer.ts) runs across targets in [conformance](conformance.cjs).
The [type checks](types.ts) retain ordinary writes and reject invalid shapes.
The [vectors](assert.cjs) cover 1, 60, 600, 900, 3,600, 28,800 and the maximum
seconds, dynamic session arithmetic, invalid values, conflicts, both writer
orders at equality, delayed reclamation and ambiguous dispatch.

Run `node wasm/scripts/run-wasm-tests.cjs --task fastly-conditional-kv --no-report`
for the generated Wasm check. The injected ABI host decodes the actual config
and uses an independent clock for immediate reclamation. It cannot establish
hosted deletion timing. Replay the cases through the installed provider. Observe a short hosted TTL, eventual absence and
atomic re-creation on an isolated key. A bounded observation timeout is
inconclusive. Preserve the original candidate rejection as historical evidence.
