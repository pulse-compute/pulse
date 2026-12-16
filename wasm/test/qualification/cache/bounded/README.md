# BOUND-04B · Installed qualification

This local proof uses the private cache fixtures and no Fastly account.
The [frozen plan](../../../../../docs/internal/bound-00/qualification.md)
owns the budgets and the separate hosted gates. Production support and
hosted readiness remain open. See [BOUND-05](hosted/README.md) for
the hosted replay and the gates that remain blocked.

## Reproduce

Use a clean checkout with its frozen dependencies, Node 24.18.0, pnpm
12.4.2 and Linux x64 Viceroy 0.22.0. The worker verifies the engine digest.
From the repository root run the following with an outside output directory.

```sh
export PULSE_VICEROY_BIN=/absolute/path/to/viceroy
out=$(mktemp -d)/candidate
node wasm/test/qualification/cache/bounded/prepare.cjs "$out"
```

Retain the printed SHA-256 separately. Verify it before consuming the bundle.

```sh
node wasm/test/qualification/cache/bounded/verify.cjs "$out" "$RECEIPT_SHA256"
```

The preparation command builds the [terminal controls](../../terminal/README.md)
and reuses their exact Pulse tarballs through a temporary loopback registry.
A second clean npm consumer installs the synchronous, bounded and sensor
fixtures from packed tarballs. Both consumers verify installed package bytes
and remove their temporary roots. The worker requires no checkout imports.
Node's experimental Wasm type reflection is enabled only for the worker.

## Read the evidence

- `receipt.json` pins the clean source, terminal receipt, packages, engine,
  wait contract, Wasm, signatures and reports. The verifier checks the
  separately supplied digest first and reconciles the complete schedule
  and summaries. Use the matching checkout for verification.
- The installed CLI rejects the synchronous grant for the bounded package.
  Build, live report, artifact replay and comparisons cover both budgets.
  The independent signature table checks parameter and result types, names
  and multiplicity. A reader lacking wait support must reject bounded Wasm.
  Unused declarations preserve bytes for an identical ordinary plan.
  Distinct authored inputs are compared by size and signatures.
- The terminal receipt covers GRIP and its injected controls. The sensor
  exercises release and acquisition on its own ABI. The `controls` section
  records separate Viceroy runs for four-fragment live and prepared reads.
  Both check fresh authorization, byte identity and rollback.
- For BOUND-05 retain the exact `sync-2000.wasm`, `bounded-2000.wasm`,
  `sync-1000.wasm` and `bounded-1000.wasm` files with the bundle. Each
  serves GET `/page` with a private `origin` backend. Only policy receives
  the synthetic credential. It selects the winner, mode and optionality.
  Content is the existing synthetic UTF-8 representation. No follower
  fallback, client-selected omission, cache handles or credentials appear
  in responses. Fixed `x-result` markers distinguish fill, hit, bypass,
  timeout and skip. A timeout or skip can yield a public omission or a
  controlled 503. Neither counts as delivery.

## Interpret the matrix

Both lanes exercise the same 154 trials and 2,170 requests, excluding the
independent controls. Use `local.summary` for HTTP timings and
`injected.summary` for deterministic clock results. Groups separate budget,
variant, schedule and role. Percentiles use nearest rank. Overrun is elapsed
time beyond the original request budget. Byte totals include error and
omission bodies. The per-request ledger records status, class, bytes, policy
and content calls. It excludes private request data.

Each delay gets ten 12-client cold bursts per budget and variant. The
owner reaches content first. Five optional and six required followers
join it. Each burst has exactly one content read and twelve warm hits.
The local backend uses a fresh winner per trial and alternates variant order.
The injected lane replays the owner's publication time for each follower.
It checks exact select allowances, transfer or drop, cleanup and one send.

The limited-time runs hold both policy replies until the later owner
requests content. Five trials each target 350 and 200 ms left. The original
1,000 ms race uses one earlier caller at 550/750 ms. The 2,000 ms late
schedule runs twice at 1,100/1,500 ms. Each variant also revokes five
owners at recheck, requires explicit cancellation and tests a fresh fill
and warm hit. Denial and emergency bypass run separately.

Viceroy observes HTTP completion, backend receipts and process teardown.
The programmed offsets and client observations cannot establish exact
guest clock deltas, individual handle release, or a pending transition.
Keep injected and client times separate. Hosted overlap, POP placement,
interruption, historical controls and release decisions remain BOUND-05
or later work. Never deploy the synthetic backend as an application.
