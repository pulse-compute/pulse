# PUL-00 · Standalone edition proof

The pinned consumer publishes and reads all 5,000 rows on Node JavaScript,
Node Native and Fastly Native with injected storage. Keep dense editions in
bounded parts. Carry the JavaScript oversize response into PUL-01 for disposition.

## Reproduce

On Linux x64 with Node 24.24.0 and npm 11.21.3, use the unpacked QUAL-00
`pack` directory. The working pack came from Pulse
`f0e4c355f43562961def84fe5eb34fb6fe6edc1f`. Its registry version alone
does not identify the bytes. To regenerate it in a separate clean checkout
of that revision, use pnpm 12.4.2, run
`pnpm install --frozen-lockfile --ignore-scripts` and
`pnpm run release:pack --out /absolute/path/to/pack`.

From this revision, run the following with npm registry access or a populated cache.

```sh
node --no-global-search-paths wasm/test/release/pul-00/run.mjs /absolute/path/to/pack > result.json
cmp result.json wasm/test/release/pul-00/baseline.json
```

The runner verifies the pack manifest and each tarball before installation.
It installs into a new temporary directory with scripts disabled, verifies
all 20 package versions and integrities, and checks the eight external
installations against a digest of their sorted paths, versions and integrity
strings. Only the conventional fixture and generated literal config enter
the consumer. The application imports public packages. The evidence driver
uses installed test helpers, including private host paths, without adding
exports. It runs serially to observe unmodified Wasm instances and removes
the temporary directory on exit. A mismatch or unexpected outcome fails the
process. Only a completed matrix emits a JSON receipt.

To test another trusted pack with the same dependency set, supply its
independently verified manifest SHA-256 as a second argument. Compare
outcomes and counters separately from artifact identities. Keep the pinned
baseline until the working build changes deliberately. This is an opt-in
experiment requiring a pack, outside the ordinary portable test selection.

## Results on 29 December 2026

Each row contains an ordered ID, title and padded summary. The framing
matches the application pressure experiment by byte count. All bytes here
are ASCII. Each part goes through schema decode and encode, conditional
S3 PUT, independent reader GET and exact comparison. Before the KV head
write, the guest reads every named part again and checks its digest.
A fresh invocation selects the published manifest. Separate reads verify
every returned byte, the order and all 5,000 IDs against the original input.

| Shape | Serialized bytes | Parts | PUT / GET | Result on all three |
| --- | ---: | ---: | ---: | --- |
| 300 bytes per row | 1,505,232 | 1 | 1 / 3 | Complete |
| 418 bytes plus 1,920 bytes in the final summary | 2,097,152 | 1 | 1 / 3 | Complete |
| 419 bytes per row | 2,100,232 | 1 | 0 / 0 | Request refused |
| 2,000 bytes per row | 10,005,232 | 1 | 0 / 0 | Request refused |
| Same dense rows in five groups of 900 and one of 500 | 10,006,392 | 6 | 6 / 18 | Complete |

The six-part result includes 1,160 bytes of additional framing. The GET
counts include stage verification, pre-publication verification and cold
consumption. They exclude KV. The driver supplies a trusted manifest and
simulates two writers with one observed generation in a fixed order.
It checks insert conflicts, a missing or changed part, a changed-byte
retry under the same key, and interruption before and after storage commits.
An unknown CAS resolves by reading the head and comparing the exact wire
and generation. Retrying with the stale token must conflict without advancing
the winner. A fresh token then succeeds. HTTP 200 on the probe's publish
route transports the actual KV result, including conflict and unknown.

## Independent limits

- The text-only route accepts 2,097,152 bytes. One more byte stops before
  dispatch. Node Native raises `PULSE_BODY_TOO_LARGE`. Fastly Native returns
  413. The direct Node JavaScript runtime returns 500 with a rejected
  `request.body.text` effect carrying `PULSE_BODY_TOO_LARGE`. Review this
  mapping before making a common HTTP status claim.
- Adding a byte inside the handler after a full-size request reaches the
  S3 binding. All three return `not-stored` with reason `too-large` before
  sending a PUT. A separately seeded oversized object produces one GET
  and the fixture's 503 with no edition returned.
- The Native read-loop policy charges up to 64 MiB and 1,048,576 value/edge
  units per execution. Both guests complete 15 reads of 2 MiB and stop on
  read 16. Decoding batches of 10,000 numeric elements completes 34 batches
  and stops on batch 35. Both raise `PULSE_RUNTIME_MEMORY_LIMIT_EXCEEDED`.
  Fastly records error 1010 at stages 172 and 173 respectively. No write
  follows failure. A fresh invocation succeeds. JavaScript completes both
  adjacent controls without the Native budget.
- In the dense six-part publication invocation, Node Native charged
  20,050,808 bytes and Fastly Native charged 20,033,398. The receipt records
  each invocation's accounting and terminal linear memory in bytes. These
  counters measure neither process RSS nor live heap size.

Fastly JavaScript is a negative build check for the explicit conditional
KV and S3 capability blocks. No fallback is allowed. The other profiles
use actual compiled artifacts with the Node reference KV authority or
Fastly injected ABI host and in-memory object responses. This proves
behavior for the modeled outcomes only. It provides no live service,
distributed ordering, throughput, release seal or deployment evidence.
