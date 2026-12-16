# CACHE-04A · Installed Fastly Native replay

This is an evidence harness for the experimental returning contract. The two
private cache fixtures are installed separately from the release packages.
Only the transaction fixture owns a claim. Neither package is published.

## Reproduce

Use a clean checkout, Node 24.18.0, pnpm 12.4.2 and the Linux x64 Viceroy
0.22.0 binary pinned in the worker. The harness checks its SHA-256 before
execution. From the repository root, choose a fresh path outside the checkout.

```sh
pnpm install --frozen-lockfile --ignore-scripts
export PULSE_VICEROY_BIN=/absolute/path/to/viceroy
out=$(mktemp -d)/candidate
node wasm/test/qualification/cache/prepare.cjs "$out"
```

Save the printed receipt digest separately. Before using the retained bytes
for CACHE-04B, verify them in a checkout of the same revision.

```sh
node wasm/test/qualification/cache/verify.cjs "$out" "$RECEIPT_SHA256"
```

The terminal harness creates the release pack and GRIP controls. The second
consumer installs that same pack through a read-only local registry. Both
consumers verify the installed closure. The cache fixture contributions have
fixed reviewed pins in routes.cjs. The worker checks CLI builds, current
reports, saved inventories, source-free artifact replay, comparisons and final
binary signatures. Node's experimental Wasm type reflection flag applies only
to the test worker. The CLI runs in a separate process.

Compare the bare and unused CLI builds at the same profile without a request
budget. The policy, HTTP and cache routes use a 1,000 ms budget. A separate
same-plan test requires byte equality with both sets of unused declarations.
Different authored source files can change hashes even at identical size.

## Read the receipt

Each of the four Router binaries has one GET route named after its ID.
All use a synthetic backend named `origin`. The harness owns initial
authorization, winner and recheck responses. The live route joins four
parallel fragments. Prepared reads one document. Both cache variants fill
from that same document. The only valid synthetic UTF-8 publication is a
deterministic function of all eight key fields. The guest compares the
whole decoded string and the client compares exact bytes. This fixture
does not implement a production publication format or independent response
status and digest validation for arbitrary content origins.

The initial check runs before lookup. Successful reads recheck the grant and
winner before delivery or fill. Counts separate both policy calls from
content reads. Each cold burst has a fresh key, 12 concurrent clients and
75 ms of synthetic content delay. Its warm replay uses the same key.
The receipt preserves actual counts even if collapse differs. Percentiles
are nearest rank across client elapsed times, including policy and local
transport. Compare the delayed live and prepared controls separately from
the undelayed repeats. Expiry uses a two-second TTL and 2.2 seconds of sleep.

The follower test holds the leader until a second request passes initial
authorization, then denies the follower on recheck. It does not measure time
inside a host call. The separate injected traces use the exact installed
binaries to exercise reader close, writer close, failed write abandonment
and revocation. Viceroy supplies HTTP, origin-count and process cleanup
evidence. It cannot attest individual guest closes. Runtime credentials,
keys, publication bodies and the private backend address stay out of receipts.

This is local evidence only. CACHE-03B's synchronous waiter overrun remains
open. Do not promote transactions, infer POP behavior or deploy this synthetic
origin as an application from these measurements.

See the [CACHE-05A operator and package-author guide](operators/README.md)
for a separate executable example with authorization, integrity checks,
bypass, rollback and bounded diagnostics.

For the independently packed synchronous and bounded candidates, see
[BOUND-04B installed qualification](bounded/README.md).
