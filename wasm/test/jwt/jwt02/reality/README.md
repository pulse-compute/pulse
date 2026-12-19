# Native composition provider proof

This follows JWT-02.3 with real HTTP execution of four separately built,
installed Fastly Native artifacts: RS256 baseline, RS256 plus HMAC, RS256 plus
schema only, and the generic ingress/auth/schema/assets/KV/worker consumer.
It is qualification evidence, not a new feature or aggregate RC seal.

Run from a clean committed checkout using the release-pinned toolchain:

```sh
node wasm/test/jwt/jwt02/reality/prepare.cjs /absolute/fresh-bundle /absolute/private-proof
node wasm/test/jwt/jwt02/reality/local.cjs /absolute/fresh-bundle /absolute/private-proof/proof.json /absolute/pinned-viceroy /absolute/fresh-local.json
python wasm/test/jwt/jwt02/reality/package.py /absolute/fresh-bundle /absolute/pinned-fastly /absolute/fresh-packages
```

The preparation packs all 20 candidate packages, installs outside the checkout
with scripts disabled, and compares installed files with exact tarballs before
and after building. Production linker/import audits stay active. Separate final
Wasm inspections require fixed 32-page memory, no start and no memory growth.
Source, packages, harness, public JWK and final artifacts are hash-bound. Private
test keys live in a separate mode-0600 file and must never enter public evidence.

Viceroy is the repository's pinned 0.18.0 binary. The runner starts a fresh engine
and private configuration for each artifact, then executes the retained Wasm.
Readiness may poll; acceptance requests are not retried. Each negative consumer
request is followed by an authenticated command lookup proving no committed
value. This is observable state evidence, not a claim of zero internal hostcalls.
Asset GET/HEAD, exact/conflicting command replay, worker auth/projection and
healthy requests after failures retain exact response checks.

A loopback relay discards a real accepted command's response and resets the
client connection. Explicit replay must find the original value. This is client
acknowledgement loss, not injection of a KV acknowledgement failure. A separate
client writes a partial JSON upload and destroys its socket; the command remains
absent and a subsequent healthy request succeeds. Guest cancellation propagation,
host handle counts and whole-memory erasure are not observable over HTTP. The
existing emitted-Wasm ABI tests retain those internal checks. Engine shutdown
and private temporary-config removal are checked separately in the local receipt.

## Hosted resource plan

Hosted execution requires explicit authorization to use a Fastly management
credential. Use only four new temporary Compute services, one new secret store,
one new config store and three new KV stores. All names share a fresh
`pulse-composition-` run prefix. No existing application resource is modified.
Only synthetic keys, a public verification JWK, generic commands and a small
HTML asset are used. The ordinary emitted Wasm is packaged without recompiling
or adding metadata. The pinned CLI computes the provider package identity.

After credential authorization, put the token in the private directory's
`api-token` file with mode 0600; never include it in commands or receipts.
The following are explicit mutations and are separate from local qualification:

```sh
python wasm/test/jwt/jwt02/reality/control.py provision --auth-dir /absolute/private-proof --packages /absolute/fresh-packages
python wasm/test/jwt/jwt02/reality/control.py activate --auth-dir /absolute/private-proof --packages /absolute/fresh-packages
# Supply FASTLY_API_TOKEN privately through the execution environment.
node wasm/test/jwt/jwt02/reality/hosted.cjs /absolute/fresh-bundle /absolute/private-proof/proof.json /absolute/fresh-packages/hosted-config.json /absolute/fresh-hosted.json
# Retire owned resources after either success or failure.
python wasm/test/jwt/jwt02/reality/control.py cleanup --auth-dir /absolute/private-proof --packages /absolute/fresh-packages
```

The hosted runner checks active version, domain, exact package and resource
bindings before and after each artifact's requests. HTTP case success alone is
insufficient. Keep cleanup evidence separate: deactivate/delete the four owned
services, empty/delete only the three owned KV stores, delete the two other
owned stores, verify absence/deleted-inactive tombstones, and remove private
fixture keys. The owner's management token is not revoked by the harness.

Provisioning records each created identity immediately. An uncertain create is
not automatically retried; reconcile its recorded unique name before continuing
or cleaning up. Partial failures and failed receipts remain retained. A missing
credential or blocked activation cannot be reported as hosted qualification.
Do not reuse stores from a previous acceptance attempt: expected first writes
must encounter fresh state. Keep all evidence generic and application-independent.

## Status

Implementation and exact-candidate execution results are recorded separately in
the PR evidence. The existence of these scripts establishes no passing provider
result. Sustained-load work and downstream adoption remain separate tracks.
