# `@pulse-compute/jwt`

**npm:** [`@pulse-compute/jwt`](https://www.npmjs.com/package/@pulse-compute/jwt)

`@pulse-compute/jwt` provides bounded, provider-neutral JWT verification and signing for
Pulse handlers.

```bash
npm install @pulse-compute/jwt@1.0.0-rc.1
```

## Verify a bearer token

```ts
import { jwt } from '@pulse-compute/jwt'

const verified = await jwt.verify(
  ctx,
  jwt.bearer(ctx.req),
  {
    algorithms: ['HS256'],
    key: { type: 'secret', binding: 'JWT_SECRET' },
    issuer: 'https://issuer.example',
    audience: 'pulse-api',
  },
)
```

The provider resolves request-owned secret material and passes bounded bytes to
`@pulse-compute/crypto`. JWT authenticates the compact JWS before exposing
claims, captures one wall-clock instant after authenticity, evaluates
registered claims, and then applies an optional runtime schema. Results are
detached and deeply frozen.

## Verify an ID token from a JSON response

An exchange can supply a compact token directly. For example, bind the
decoded response in the handler before verification.

```ts
const exchange = await ctx.fetch('https://issuer.example/token', {
  method: 'POST',
  body: formBody,
}).json<{ id_token?: string }>()
```

Use `exchange.id_token` as the second argument of `jwt.verify`. Keep the
verification options inline. For an RS256 exchange, select `RS256` in the
profile and policy, supply the issuer's public JWK or JWKS, set
`issuer` and `audience`, and require the claims the application relies on,
including `exp`. The handler owns the exchange and the login transaction.
Before creating a session, require an expected nonce from that transaction
and compare it with `verified.claims.nonce` after verification. A required
claim checks presence only.

For an exchange where the HTTP status controls acceptance, register a token
response schema with a required string `id_token`. Check the status and value
before passing the nested field to verification.

```ts
const reply = await ctx.fetch('https://issuer.example/token', {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: encodedForm,
}).jsonWithStatus<{ id_token: string }>('app.TokenReply')
if (reply.status !== 200 || !reply.value) return ctx.text('declined', { status: 401 })
const verified = await jwt.verify(ctx, reply.value.id_token, {
  algorithms: ['RS256'],
  key: { type: 'jwk', key: { kty: 'RSA', n: 'REPLACE_WITH_PUBLIC_MODULUS', e: 'AQAB' } },
  issuer: 'https://issuer.example',
  audience: 'client',
  requiredClaims: ['sub', 'iat', 'exp', 'nonce'],
})
```

Replace the example modulus with a literal public key or use the Fastly
Native refresh form below. A non-2xx status returns a null value. The handler
decides which successful statuses to accept. With a registered response
schema, malformed JSON and missing required fields fail during decoding.

The canonical lowerer admits a direct field of a preceding `const` initialized
with `await ctx.fetch(...).json()` or `.json('app.TokenReply')` in the same
block. For `.jsonWithStatus('app.TokenReply')`, use `reply.value.id_token`.
This applies to Native and JavaScript projects. The value passes unchanged to the same compact-JWS
verifier. A missing or empty field fails with `PULSE_JWT_TOKEN_REQUIRED`.
A non-string or malformed compact token fails with `PULSE_JWT_MALFORMED`.
The verifier never reads the incoming Authorization header for this input
or strips a Bearer prefix from the field. Keep tokens and exchange bodies
out of application logs and error responses.

Other expressions, including a local holding a freshly signed token, remain
unsupported (`PULSE_JWT_TOKEN_SOURCE_UNSUPPORTED`). Use separate requests to
exercise issuance and bearer verification.

## Algorithms and keys

The Release Candidate supports HS256, ES256 and RS256 verification. ES256 accepts inline public
P-256 JWKs or static JWKS values with at most 16 entries. Key selection is
deterministic and fails closed for duplicate, missing, ambiguous, or unknown
identities.

EdDSA, remote discovery, custom crypto providers, and automatic
fallback are not part of this release.

## Refresh RS256 verification keys on Fastly Native

Select `RS256` in the profile and bind the key endpoint to the issuer's
trusted HTTPS backend. Configure the exact issuer and key URL in source.
They can have different origins. The application owner establishes that
relationship. No token field can supply a key, issuer policy or URL.

```ts
const doc = await ctx.fetch('https://issuer.example/jwks')
  .json<{ keys: { kty: 'RSA', kid: string, n: string, e: string }[] }>()
const verified = await jwt.verify(ctx, exchange.id_token, {
  algorithms: ['RS256'],
  issuer: 'https://issuer.example',
  audience: 'client',
  requiredClaims: ['sub', 'exp'],
  key: { type: 'jwks', keys: doc.keys },
})
```

Use the preceding exchange example or pass `jwt.bearer(ctx.req)`. Keep the
key fetch and verification adjacent in the same block. The fetch takes one
literal HTTPS URL with no credentials, query or fragment. A target must
declare `jwt.verify.fetched-jwks`. Node and Fastly JavaScript projects and
Node Native reject this form with `PULSE_PACKAGE_TARGET_UNSUPPORTED`.

In strict projects with registered schemas, bind the key response too.
Use `.json<KeySet>('app.KeySet')` with an appropriate registered schema.
The complete response must pass the provider's key checks before schema
projection. Dropping an invalid key or private field in a codec cannot make
the response eligible.

Each verification issues one GET with Fastly cache bypass. The response
must be HTTP 200 with `application/json` or `application/jwk-set+json`,
absent or zero `Age`, and at most 16 KiB of UTF-8 JSON, subject to the
deployment's lower body limit. The only top-level member is `keys`. Supply
1–16 public RSA verification keys under the RS256 rules below. Every key
must have a unique nonempty `kid` of at most 256 UTF-8 bytes. The token must
select exactly one key. A malformed entry invalidates the entire set.

For rotation, publish both keys before switching signers. Removing a key
takes effect on the next successful fetch. Unknown IDs, invalid sets,
redirects, aged responses and failed refreshes stop verification. There is
no retry, last-known-good copy or cross-request key cache. The issuer must
serve the current set. Pulse cannot detect an origin returning obsolete keys
in a fresh 200 response.

The projection `keys: [{ kty: 'RSA', e: 'AQAB', n: doc.keys[0].n }]`
requires exactly one valid key with that exponent. Its ID must match the
token or both must omit the ID. If the policy omits `issuer` in this form,
the key URL's HTTPS origin is the exact expected issuer. Use the full
`doc.keys` form for overlapping keys.

## Issue a short-lived worker token

```ts
const token = await jwt.sign(ctx, {
  iss: 'catalog', aud: 'projection-worker', sub: 'scheduler',
  scope: 'reconcile', job: 'projection', epoch: 7,
  method: 'POST', path: '/step', bodySha256: bodyDigest,
}, {
  algorithm: 'HS256',
  key: { type: 'secret', binding: 'WORKER_KEY' },
  expiresInSeconds: 45,
})
```

Select `HMAC-SHA256` in the profile's `crypto` configuration. A profile that also
verifies HS256 tokens selects both `HMAC-SHA256` and `HS256`. Provision a
32–4096 byte secret under the named binding; Fastly also needs
`fastly.bindings.secretStore`. Keys are resolved at execution and are never embedded in
the application artifact.

Signing is a request-owned effect on Node and Fastly, with Native guest HMAC/ES256
and explicit JavaScript Web Crypto realizations. Native calls require literal
options and a direct awaited local assignment or keyed `ctx.parallel` member.
Claims can be computed within the supported handler language.

The development package accepts an optional fourth argument,
`jwt.sign(ctx, claims, options, expiresAt)`. Pass a trusted session deadline
in whole Unix seconds. The effective expiration is the earlier of that
deadline and `iat + options.expiresInSeconds`. The provider checks the
deadline against its signing clock, so time spent before signing cannot
extend the session. An expired, fractional, out-of-range or explicitly
missing deadline fails issuance. The literal lifetime must still be valid.
Omitting the fourth argument retains the original behavior.

The protected header contains the selected `alg`, `typ: "JWT"`, and an
optional explicit `kid`. One trusted
provider clock reading supplies integer `iat` and `exp`; `expiresInSeconds`
must be a positive safe integer, with an expiration within the supported
JavaScript Date range (at most 8,640,000,000,000 epoch seconds). Pulse imposes
no application lifetime ceiling; the 45-second worker lifetime above is an
application choice. Verifiers enforce their configured expiration and maximum-age
policies. Caller-supplied `iat`, `exp`, and `nbf` are rejected. The result
is a compact JWT string. The signer does not validate application authorization:
the caller chooses issuer, audience, subject, scope and request binding claims,
and the worker must verify them against the actual request.

Claims must be an ordinary JSON object, with no accessors, methods, sparse
arrays, cycles or non-finite numbers. Limits are 32 levels, 1024 values
including the root, and 8192 UTF-8 bytes after adding timestamps. Secrets,
claim strings, serialized claims, signatures and tokens are registered for
request log redaction. Invalid inputs, unavailable authority and crypto
failures terminate the effect without fallback or retry.

## ES256 issuance and key rotation

Use the same effect with `algorithm: 'ES256'` and select `ES256` in the crypto
profile. Add `kid: 'rotation-1'` when the verifier selects from a static JWKS.
The `kid` is optional, nonempty when supplied, at most 256 UTF-8 bytes, and
must not contain NUL. HS256 signing also accepts this header field.

The named secret must contain a UTF-8 JSON private P-256 JWK with `kty: 'EC'`,
`crv: 'P-256'`, and canonical unpadded base64url `x`, `y`, and `d` members of
32 bytes each. The private scalar must be valid and match the public point.
Optional metadata is restricted to `alg: 'ES256'`, `use: 'sig'`,
`key_ops: ['sign']`, a boolean `ext`, and a bounded `kid`. If both the secret
and options specify `kid`, they must agree. Unknown or duplicate members,
public-only keys, other curves, and PEM input are rejected. The JSON secret
has the same 4096-byte upper bound as HS256 secret material.

Provision the private JWK through the provider secret binding; give verifiers
only its public `kty`, `crv`, `x`, `y`, and matching `kid`. Do not copy private
`d` or signing-only metadata into verification options. Rotation requires
provisioning the new secret and updating the verifier's static public keys;
Pulse does not discover or rotate keys automatically.

Native ES256 signs deterministically using RFC6979 in the crypto-owned Rust
guest. JavaScript uses runtime Web Crypto. Both return a 64-byte JOSE signature;
applications must not depend on signatures being byte-identical across runtimes.
The current four-target fixtures include independent signature verification,
invalid private keys, redaction, and a complete Fastly Native CLI build. They
are development evidence, not live Fastly or aggregate release acceptance.

## Boundary

JWT verifies identity claims; it does not authorize application or host
behavior. The package root is the supported application contract. Provider,
compiler, and Native lowering exports are first-party integration surfaces and
are not application APIs.

## Related material

- [Crypto verification](./crypto.md)
- [Project configuration](../reference/project-config.md)
- [Provider and target compatibility](../reference/compatibility-matrix.md)
- [Package-owned lowering](../concepts/package-owned-lowering.md)


## RS256 issuance and verification

Select `RS256` in `pulse.crypto` and in `jwt.sign` options. The named secret
contains a UTF-8 JSON private RSA JWK with `kty: "RSA"`, `n`, `e`, `d`, `p`,
`q`, `dp`, `dq`, and `qi`. Its total encoded size is at most 4096 bytes.
Optional metadata is `alg: "RS256"`, `use: "sig"`, `key_ops: ["sign"]`,
boolean `ext`, and a `kid` of at most 256 UTF-8 bytes. If signing options and
the secret both carry `kid`, they must agree. Never put private JWKs into
application source or verification options.

All targets support `algorithms: ['RS256']` with an inline public JWK
or a static JWKS of at most 16 entries. Public keys require only `kty`, `n`, and
`e`; optional `alg`, `use`, `key_ops: ['verify']`, and `kid` follow the same
policy. Private, certificate, multi-prime (`oth`), and unknown fields are
rejected. Duplicate `kid` values reject the set; selection is exact by `kid`
or requires one eligible key. Failure never retries another key.

Supported modulus sizes are exactly 2048, 3072, and 4096 bits, with an odd
public exponent from 3 through 4294967295. JWK integers use minimal unsigned,
canonical unpadded base64url. Private keys require two distinct, odd factors
of half the modulus width with their top bit set. Crypto checks `n = p*q`,
`d < n`, the two reduced exponents, their relation to `e`, and `q*qi mod p`.
These checks establish consistency; key generation and primality testing
remain outside this API.

RS256 means RSASSA-PKCS1-v1_5 with SHA-256. RSA-PSS is not accepted. Signatures
are exactly 256, 384, or 512 bytes, and original signing input is bounded to
12288 bytes. Issued claims retain the 8192-byte bound and application-owned
positive safe-integer lifetime. The provider owns secret lookup and clock
capture; authenticity precedes claim validation.

Node and Fastly JavaScript use Web Crypto. Both Native providers use the
pinned BearSSL 0.6 `i31` code in the shared signature guest. Each signer
verifies its output before returning it. JavaScript uses BigInt to check
redundant private key fields during import; that validation and the engine's
key handling have no Pulse constant-time guarantee. Native uses BearSSL's
constant-time arithmetic design; compiled Wasm timing still depends on the
engine and CPU. See the Crypto guide for the implementation assumptions.

Native RS256 and ES256 share one linked guest. Linked SHA-256/HMAC and schema
composition uses explicit initialization and a shared allocator within the
existing fixed 2 MiB memory. The JWT-02.3 installed gate requires independent
MAC, schema-only and combined execution, plus ES256/RS256 signing and
verification alongside SHA-256, HMAC and S3 on Node and Fastly Native.
Managed values must still fit the fixed heap. Fastly Native retains one
verification algorithm per artifact; mixed ES256/RS256 issuance is supported.
Injected Fastly hosts are local evidence, not deployed-service confirmation
or an aggregate release seal. Exact candidate qualification does not upgrade
an existing consumer's package pin.

## Installed workflow qualification

The focused `jwt-installed-workflow` gate installs exact candidate packages
outside the source checkout, with lifecycle scripts disabled and no workspace
links. It exercises ordinary `doctor`, `inspect`, `test`, `build` and finite
`dev` startup/request/shutdown for HS256, ES256 and RS256 on the four provider
profiles. Native test evidence is matched to the emitted Wasm hash. Package
bytes are checked before and after execution, and private signing material
must not appear in build artifacts.

Rotation coverage uses distinct old and new keys: accept both during the
explicit overlap, reject the retired key, reject a selected wrong key without
retry, and issue successfully after malformed-key/signature failures. HS256
rotation replaces a named secret binding; it is not static JWKS selection.
An installed Node provider probe checks cancellation before/during secret
resolution, temporary byte cleanup on an injected signing failure, and
independent signature verification after recovery.

The same gate builds composition probes for signature plus SHA-256, HMAC and
S3, mixed ES256/RS256 issuance, and mixed verification. `stab03-installed`
adds the 20-cell JWT-02.3 Native execution matrix and a generic consumer with
ingress proof, independent identity, schemas, assets and conditional writes.
It checks final artifact identity, independent crypto/SigV4 results, invalid
inputs, cancellation, cleanup and deterministic combined builds. A blocked
Native composition fails this gate; JavaScript success cannot substitute.

Fastly JavaScript still rejects S3 with `PULSE_PROVIDER_CAPABILITY_UNSUPPORTED`
and reason `fastly-javascript-s3-raw-headers-unavailable`. Fastly Native still
requires a single verification algorithm per artifact. Fastly `test`/`dev`
and composition evidence use local provider fixtures, not a deployed service
or the actual Fastly JavaScript engine. No live-provider or aggregate release
acceptance follows from these gates.
