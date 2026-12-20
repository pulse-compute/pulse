# One-shot SHA-256 comparison

This is a local, opt-in experiment for [#655](https://github.com/pulse-compute/pulse/issues/655).
It runs an installed Fastly Native application and isolated variants of its generated AssemblyScript.
Nothing here installs a dependency in Pulse, publishes a package or selects a new default.

## Reproduction

Use Node 24, Viceroy 0.22.0, an isolated, trusted npm consumer of the integrated
[Pulse candidate](https://github.com/pulse-compute/pulse/commit/acc87dcc2e4b86423fcb263f5d349ed7afc14f3a)
with AssemblyScript 0.28.18, and the [pinned ChainSafe package directory](https://github.com/ChainSafe/ssz/tree/5681f3311e0b0ca55aac1d51fdd999af042c5fbf/packages/as-sha256).
Point `CONSUMER` at the directory containing package.json and node_modules. The consumer
needs the CLI, Pulse, crypto and Fastly provider with their candidate dependencies.
The builder executes the installed toolchain, verifies both scalar source files and requires
a byte-identical stock rebuild. The optional fourth build argument is an installed Fastly JS
SDK directory for the prepared-byte reference.

Run in a fresh external directory. Set `TEST` to the absolute path of this test directory
and `PULSE_VICEROY_BIN` to the absolute path of Viceroy. Use synthetic data only.
Supply a JSON object with five short strings per key. For a standalone size control use

```sh
node -e 'console.log(JSON.stringify(Object.fromEntries([95,100,194,457].map(n=>["size"+n,Array.from({length:5},(_,i)=>String(i).padEnd(n,"x"))]))))' > samples.json
node "$TEST/build.cjs" output "$CONSUMER" "$AS_SHA256" ${SDK_DIR:+"$SDK_DIR"}
```

Omit the last argument entirely for a Native-only run. Keep the generated build
directory local. It links to the consumer, and contains derived sources and binaries.
Use a fresh output filename for each attempt.

```sh
node "$TEST/state.cjs" output "$AS_SHA256" > state.json
node "$TEST/run.cjs" output samples.json a.json 65501 30
node "$TEST/run.cjs" output samples.json b.json 65502 30
node "$TEST/summary.cjs" output/builds.json samples.json a.json b.json > matrix.json
node "$TEST/run.cjs" output samples.json c.json 65503 100 public-pair
node "$TEST/run.cjs" output samples.json d.json 65504 100 public-pair
node "$TEST/summary.cjs" output/builds.json samples.json c.json d.json > paired.json
```

## Interpretation

Each round shuffles cases and then implementation order. One loopback request runs at a time.
Each launch excludes five warm-up rounds, retains raw attempts and checks all responses
against Node SHA-256 and exact UTF-8 length. Only aggregate complete runs with identical
build, sample and engine identities. Quantiles use nearest rank. Saved time is the
within-round stock measurement minus its paired alternative. Wins count positive savings.

| Arm | Only the one-shot byte entry changes |
|---|---|
| stock | Installed CLI output, reproduced with the provider's optimization and retention settings |
| blocks | Copy complete blocks into the existing compressor and use its existing tail handling |
| scalar | Pinned upstream scalar functions with shared mutable state and scratch |
| scoped | Same scalar rounds with local registers and one cleared per-call allocation for words, counters, block and schedule |
| web | Optional JS Web Crypto reference for prepared bytes only |

The untouched HTTP route uses the existing schema-less JSON digest fixture pattern.
The public comparison sends the full text and includes JSON transport, parsing, validation,
UTF-8 encoding, hashing and the response. The follow-up `public-pair` selection restricts
traffic to the stock and scoped public modules and omits the 1 MiB upload.

The separate clock modules add WASI monotonic timing. `hashNs` covers the one-shot
byte call. `guestNs` also covers text framing or byte-result formatting and includes
the inner clock reads. `ns` covers HTTP through response end on the client.
The 1 MiB bytes and text controls prepare their payloads in the guest before the
inner timers. Their request totals include preparation. The JS reference starts
with prepared bytes and has no inner timer. Small measurements include timer
overhead. Compare the uninstrumented request pairs for application decisions.

The ABI check reuses a Wasm instance and compares 37 lengths, repeated calls, invalid
arguments and recovery. The state diagnostic instruments separate copies of the scalar
routines to observe normal returns only. The scoped buffer is cleared, but the stub
allocator still consumes space per call. Streaming, trap cleanup, signing, hosted performance
and release qualification are separate concerns.
