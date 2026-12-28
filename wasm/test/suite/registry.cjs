'use strict';

const path = require('node:path');

const wasmRoot = path.resolve(__dirname, '..', '..');
const node = process.execPath;

function nodeTask(file, options = {}) {
  return Object.freeze({
    command: node,
    args: [path.join(wasmRoot, file), ...(options.args || [])],
    timeoutMs: options.timeoutMs || 30000,
    evidence: options.evidence || 'unit',
    description: options.description || file,
    isolatedArtifacts: options.isolatedArtifacts === true,
    ...(options.scheduling ? { scheduling: options.scheduling } : {})
  });
}

function vitestTask(files, options = {}) {
  return Object.freeze({
    command: node,
    testFiles: Object.freeze([...files]),
    // Release preflight reads profile metadata before dependencies are installed.
    get args() {
      const vitest = path.join(path.dirname(require.resolve('vitest')), 'vitest.mjs');
      return [vitest, 'run', '--root', path.resolve(wasmRoot, '..'), ...files];
    },
    timeoutMs: options.timeoutMs || 120000,
    evidence: options.evidence || 'javascript',
    description: options.description || files.join(', '),
    isolatedArtifacts: false
  });
}

const tasks = Object.freeze({
  'binary-resource-admission': nodeTask('test/contracts/assert-binary-resource-admission.cjs', {
    description: 'B10-08A explicit resource budgets, immutable identity, larger binary inputs and unchanged HTTP Assets policy'
  }),
  'cli-report-host-extensions': nodeTask('test/cli/assert-report-host-extensions.cjs', { evidence: 'native', scheduling: { compiler: true }, timeoutMs: 180000, description: 'P12A host contribution/use-site attribution, exact import audit, historical comparison and private diagnostics' }),
  'cli-report-viewer': nodeTask('test/cli/assert-report-viewer.cjs', { description: 'PRPT-05 offline encoding, view projections and generated-output receipts' }),
  'cli-compare-workflow': nodeTask('test/cli/assert-cli-compare-workflow.cjs', { description: 'Installed public comparison adapter, passive capsule replay and safe offline output' }),
  'cli-report-workflow': nodeTask('test/cli/assert-report-cli-workflow.cjs', { description: 'PRPT-04 report CLI replay, planning, safe output and diagnostics' }),
  'cli-report-graph-diagnostics': nodeTask('test/cli/assert-report-graph-diagnostics.cjs', {
    description: 'RPT8-03 bounded graph diagnostics, exhaustive direct-call joins, privacy and passive replay', timeoutMs: 60000
  }),
  'cli-report-size-evidence': nodeTask('test/cli/assert-report-size-evidence.cjs', { description: 'PRPT-03 physical size reconciliation and attribution rejection' }),
  'cli-report-capture-proof': nodeTask('test/cli/assert-report-capture-proof.cjs', { scheduling: { compiler: true }, description: 'PRPT-03 passive final capture noninterference', timeoutMs: 120000 }),
  'cli-report-entry-proof': nodeTask('test/cli/assert-report-entry-proof.cjs', {
    evidence: 'native', timeoutMs: 120000,
    description: 'RPT8-01 production entry/stage/helper attribution and byte-preserving capture'
  }),
  'cli-report-imported-inputs': nodeTask('test/cli/assert-report-imported-inputs.cjs', {
    evidence: 'native', scheduling: { compiler: true }, timeoutMs: 120000,
    description: 'AN9-04 exact imported source receipts, passive replay, package links and freshness'
  }),
  'cli-report-handler-associations': nodeTask('test/cli/assert-report-handler-associations.cjs', {
    timeoutMs: 60000, description: 'AN9-03 bounded contextual associations, scope, explicit continuations, lanes and unknowns'
  }),
  'cli-report-relationships': nodeTask('test/cli/assert-report-relationships.cjs', {
    timeoutMs: 60000, description: 'VIS-07 compact graph, oracle parity, admission, offline queries and historical compatibility'
  }),
  'vis06-association-diagnostic': nodeTask('test/diagnostics/assert-vis06-associations.cjs', {
    timeoutMs: 60000, description: 'VIS-06 isolated association instrumentation, query parity and failed watchdog receipts'
  }),
  'cli-report-handler-topology': nodeTask('test/cli/assert-report-handler-topology.cjs', {
    evidence: 'native', scheduling: { compiler: true }, timeoutMs: 180000,
    description: 'AN9-07 integrated analytics, projection noninterference, runtime effects, imported replay, HTML and comparison'
  }),
  'cli-report-reference-provenance': nodeTask('test/cli/assert-report-reference-provenance.cjs', {
    evidence: 'native', timeoutMs: 120000,
    description: 'RPT8-02 resolved reference identities, shared consumers, unknowns, privacy and byte-preserving capture'
  }),
  'cli-report-resource-inventory': nodeTask('test/cli/assert-report-resource-inventory.cjs', {
    timeoutMs: 120000, description: 'Resource/callable source ownership, binary alias and raw-data proof, producer coverage, privacy and unchanged responses'
  }),
  'cli-report-retained-evidence': nodeTask('test/cli/assert-report-retained-evidence.cjs', {
    description: 'PRPT-02/05 completion lifecycle, safe replay, repeatable HTML and unchanged Wasm', timeoutMs: 120000
  }),
  'report-capsule-contract': nodeTask('test/cli/assert-report-capsule-contract.cjs', {
    description: 'PRPT-01 capsule identity, schema projection, completion and attribution contracts'
  }),
  'guest-json-roundtrip': nodeTask('test/release/b6-04/guest-json.cjs', {
    description: 'Guest v2 manifest/plan JSON key order, exact trust values and ordered arrays'
  }),
  'beta6-upgrade': nodeTask('test/release/b6-04/upgrade.cjs', {
    evidence: 'external', timeoutMs: 900000, description: 'B6-04 published beta.5 replacement, populated guest/cache identity and Native fail-closed evidence'
  }),
  'beta6-measurements': nodeTask('test/release/b6-04/measure.cjs', {
    evidence: 'external', timeoutMs: 2400000, description: 'B6-04 pinned integration control comparison: default and opt-in Native modes'
  }),
  'pure-helper-vocabulary': nodeTask('test/lowering/assert-pure-helper-vocabulary.cjs', {
    evidence: 'native', description: 'Helper shape/operation characterization and independent string-index proof', timeoutMs: 30000
  }),
  'pure-string-index': nodeTask('test/lowering/assert-pure-string-index.cjs', {
    evidence: 'native', description: 'UTF-16 pure-helper indexing across JavaScript and both Native providers', timeoutMs: 180000
  }),
  'pure-field-projection': nodeTask('test/lowering/assert-pure-field-projection.cjs', {
    evidence: 'native', description: 'Proven record-spread scalar field facts and independent alias/shape rejection', timeoutMs: 180000
  }),
  'pure-guarded-arguments': nodeTask('test/lowering/assert-pure-guarded-arguments.cjs', {
    evidence: 'native', description: 'Dominating optional scalar guards, branch joins and independent plan proof', timeoutMs: 180000
  }),
  'pure-argument-helpers': nodeTask('test/lowering/assert-pure-argument-helpers.cjs', {
    evidence: 'native', description: 'Typed KV and scalar projection provenance, parity and independent tamper rejection', timeoutMs: 180000
  }),
  'pure-loop-helpers': nodeTask('test/lowering/assert-pure-loop-helpers.cjs', {
    evidence: 'native', description: 'Pure validators in bounded caller loops, combined limits and invocation isolation', timeoutMs: 180000
  }),
  'pure-record-helpers': nodeTask('test/lowering/assert-pure-record-helpers.cjs', {
    evidence: 'native', description: 'Read-only structural pure helper parity, ownership and allocation proof', timeoutMs: 180000
  }),
  'pure-source-helpers': nodeTask('test/lowering/assert-pure-source-helpers.cjs', {
    evidence: 'native', timeoutMs: 120000, description: 'PF-02 scalar source helpers: sharing, Native/JavaScript parity and fail-closed plans'
  }),
  'pure-helper-contract': nodeTask('test/lowering/assert-pure-helper-contract.cjs', {
    description: 'Pure-helper source oracles and scalar/record admission'
  }),
  'callable-source-admission': nodeTask('test/callables/assert-callable-source-admission.cjs', {
    description: 'Private callable target/schema admission and authored plain Native plan handoff'
  }),
  'array-demand-n01': nodeTask('test/runtime/compiler-efficiency/n01/array-demand.cjs', {
    evidence: 'external', timeoutMs: 120000,
    description: 'N-01 bounded string/flat-record array demand matrix; no support activation'
  }),
  'suite-shape': nodeTask('test/suite/assert-suite-shape.cjs', {
    description: 'profile separation, uniqueness, and timeout budgets'
  }),
  'test-orchestration': nodeTask('test/suite/assert-test-orchestration.cjs', {
    description: 'atomic reports, deterministic slicing, timeouts, and descendant cleanup'
  }),
  'package-exports': nodeTask('test/assert-package-exports.cjs', {
    description: 'workspace package export smoke'
  }),
  boundaries: nodeTask('test/assert-boundaries.cjs', {
    description: 'workspace layout and import boundaries'
  }),
  'workspace-hygiene': nodeTask('test/assert-workspace-hygiene.cjs', {
    description: 'package-manager and workspace hygiene'
  }),
  'hidden-contracts': nodeTask('test/assert-hidden-contracts.cjs', {
    description: 'hidden contract literal scanner'
  }),
  'boundary-authority-h0': nodeTask('test/contracts/assert-boundary-authority-h0.cjs', {
    evidence: 'external',
    timeoutMs: 120000,
    isolatedArtifacts: true,
    description: 'frozen pre-Entities compiler/package/guest/provider boundary authority inventory'
  }),
  'boundary-authority-h1': nodeTask('test/contracts/assert-boundary-authority-h1.cjs', {
    evidence: 'external',
    timeoutMs: 120000,
    isolatedArtifacts: true,
    description: 'exact immutable package contribution and canonical-operation boundary lock'
  }),
  'boundary-authority-h2': nodeTask('test/contracts/assert-boundary-authority-h2.cjs', {
    evidence: 'external',
    timeoutMs: 120000,
    isolatedArtifacts: true,
    description: 'guest-link-owned exact invocation, final-artifact authorization, and no-fallback boundary lock'
  }),
  'boundary-authority-h3': nodeTask('test/contracts/assert-boundary-authority-h3.cjs', {
    evidence: 'external',
    timeoutMs: 120000,
    isolatedArtifacts: true,
    description: 'exact provider toolchain, target invocation/result, capability truth, and import boundary lock'
  }),
  'boundary-authority-h4': nodeTask('test/contracts/assert-boundary-authority-h4.cjs', {
    evidence: 'external',
    timeoutMs: 120000,
    isolatedArtifacts: true,
    description: 'aligned Crypto/JWT/provider/public type boundary and completed pre-Entities boundary lock'
  }),
  'boundary-negative-h5': nodeTask('test/contracts/assert-boundary-negative-h5.cjs', {
    evidence: 'external',
    timeoutMs: 240000,
    isolatedArtifacts: true,
    description: 'mutation-proven negative matrix for exact protected boundaries and Entities schema bridge guardrails'
  }),
  'boundary-authority-h5': nodeTask('test/contracts/assert-boundary-authority-h5.cjs', {
    evidence: 'external',
    timeoutMs: 3600000,
    isolatedArtifacts: true,
    description: 'focused boundary replay, reference-consumer conformance, and final pre-Entities seal'
  }),
  'api-surface': nodeTask('test/api/assert-api-surface.cjs', {
    description: 'provider-neutral TypeScript API and fixture type surface'
  }),
  'logging-contract': nodeTask('test/contracts/assert-logging-contract.cjs', {
    evidence: 'unit',
    description: 'logging levels, ABI, reporting resolution, and public surfaces'
  }),
  's3-design-contract': nodeTask('test/s3/assert-s3-design-contract.cjs', {
    description: 'S3 draft types, canonical input seam, exact key/body/signing vectors and bounded envelopes'
  }),
  'kv-conditional-runtime': nodeTask('test/kv/assert-kv-conditional-runtime.cjs', {
    description: 'K2 production conditional KV types, wire bounds, snapshots and outcome contracts'
  }),
  'kv-conditional-conformance': nodeTask('test/kv/assert-kv-conditional-conformance.cjs', {
    evidence: 'conformance', timeoutMs: 180000,
    description: 'K2 JavaScript, compiled Native and canonical reference races, token transport and dispatch lifecycle'
  }),
  'kv-conditional-adversarial': nodeTask('test/kv/run-k4-consumer.cjs', {
    evidence: 'conformance', timeoutMs: 180000,
    description: 'K4 project consumers: concurrent requests, retained tombstones, ABA and acknowledgement loss'
  }),
  'kv-conditional-gates': nodeTask('test/kv/assert-k4-gates.cjs', {
    description: 'K4 executable requirement and deployed evidence identity, location and uncertainty gates'
  }),
  'kv-conditional-acceptance': nodeTask('test/kv/assert-k4-acceptance.cjs', {
    evidence: 'external', timeoutMs: 1200000,
    description: 'K4 exact packed consumers and mandatory Fastly CLI/Viceroy execution; no availability skip'
  }),
  'kv-design-contract': nodeTask('test/kv/assert-kv-design-contract.cjs', {
    description: 'K1 conditional KV draft types, opaque generations, wire format, races and dispatch uncertainty'
  }),
  'kv-native-abi-feasibility': nodeTask('test/kv/assert-kv-native-abi-feasibility.cjs', {
    evidence: 'native',
    description: 'K1 compiled Wasm ABI probe for exact 64-bit generation and conditional insert options; no provider acceptance'
  }),
  's3-read-contract': nodeTask('test/s3/assert-s3-read-contract.cjs', {
    description: 'S3 read binding authority, lowering negatives and bounded result contract'
  }),
  's3-write-contract': nodeTask('test/s3/assert-s3-write-contract.cjs', {
    description: 'S3 PUT lowering, bounded outcomes, JavaScript Crypto bytes and pre-dispatch lifecycle'
  }),
  's3-write-conformance': nodeTask('test/s3/run-write-acceptance.cjs', {
    timeoutMs: 180000,
    description: 'Canonical PUT/HEAD/GET, ambiguous writes and cancellation on Node Native/JavaScript and Fastly Native'
  }),
  's3-list-delete-contract': nodeTask('test/s3/assert-s3-list-delete-contract.cjs', {
    description: 'S3 LIST/DELETE lowering, bounded options and result contracts'
  }),
  's3-transfer-conformance': nodeTask('test/s3/run-transfer.cjs', {
    evidence: 'conformance', timeoutMs: 180000,
    description: 'S3 signed staging, HEAD digest metadata, conditional copy and exact binary prefixes on three targets'
  }),
  's3-list-delete-conformance': nodeTask('test/s3/run-list-delete-acceptance.cjs', {
    timeoutMs: 180000,
    description: 'S3 pagination, signing, malformed XML and delete uncertainty across Node and Fastly Native'
  }),
  's3-public-upload': nodeTask('test/s3/put-body/assert-public-upload.cjs', {
    evidence: 'native', timeoutMs: 180000,
    description: 'Public binary upload admission, exclusive ownership, exact bytes and bounded acknowledgement on three targets'
  }),
  's3-body-read': nodeTask('test/s3/assert-body-read.cjs', {
    timeoutMs: 60000,
    description: 'AST-02A/C Node and Fastly Native bounded binary S3 response ownership and HTTP subset'
  }),
  's3-native-read': nodeTask('test/s3/run-native-read-acceptance.cjs', {
    timeoutMs: 180000,
    description: 'Exact HEAD/GET failure parity through Node Native/JavaScript and Fastly Native'
  }),
  's3-node-transport': nodeTask('test/s3/assert-node-transport.cjs', {
    description: 'Node S3 TLS wire byte fidelity, raw header duplicates, redirects and abort'
  }),
  'crypto-config-planning': nodeTask('test/crypto/assert-crypto-config-planning.cjs', {
    evidence: 'unit',
    timeoutMs: 180000,
    description: 'crypto profile replacement, reachable requirements, and deterministic target realization planning'
  }),
  'cli-stab05-compiler-replay': nodeTask('test/qualification/stab05/replay.cjs', {timeoutMs:240000,evidence:'native',scheduling:{compiler:true},description:'STAB-05 generic source replay, Native controls and real CLI failure diagnostics; no syntax expansion'}),
  'stab04-native-installed': nodeTask('test/qualification/stab04/native-installed.cjs', {timeoutMs:600000,evidence:'external',scheduling:{compiler:true},description:'STAB-04 installed Node Native sustained load, KV outage/lost-ack recovery and isolated resource retention; no hosted qualification'}),
  'stab04-installed': nodeTask('test/qualification/stab04/installed.cjs', {timeoutMs:600000,evidence:'external',scheduling:{compiler:true},description:'STAB-04 installed isolated-server sustained load, bounded outage recovery and attribution; no Native/hosted qualification'}),
  'stab04-evidence-contract': nodeTask('test/qualification/stab04/assert-metrics.cjs', {evidence:'unit',description:'STAB-04 interval attribution and incomplete/recovery/resource evidence rejection'}),
  'memory-attribution-analysis': nodeTask('test/qualification/memory-attribution/assert-analysis.cjs', { evidence:'unit', description:'Heap identity, safe aggregation and normal-GC soak budget/completion contracts' }),
  'node-idle-cpu': nodeTask('test/qualification/idle-latency/cpu-run.cjs', {timeoutMs:660000,evidence:'external',scheduling:{compiler:true},description:'Separate diagnostic CPU samples for warm, first post-idle and recovery requests; not a latency comparison'}),
  'node-scheduling-visibility': nodeTask('test/qualification/scheduling-visibility/run.cjs', {timeoutMs:660000,evidence:'external',scheduling:{compiler:true},description:'Bounded diagnostic correlation of client, HTTP dispatch and owned request timing'}),
  'node-idle-latency': nodeTask('test/qualification/idle-latency/run.cjs', {timeoutMs:1260000,evidence:'external',scheduling:{compiler:true},description:'Sequential normal-GC post-idle latency attribution with plain controls and bounded diagnostic timings'}),
  'node-normal-gc-soak': nodeTask('test/qualification/memory-soak/run.cjs', { args:['--rss-mib=512'],timeoutMs:2460000,evidence:'external',scheduling:{compiler:true},description:'30-minute snapshot-free normal-GC sustained and alternating workload against a provisional 512 MiB RSS observation budget' }),
  'node-memory-attribution': nodeTask('test/qualification/memory-attribution/run.cjs', { timeoutMs:660000,evidence:'external',scheduling:{compiler:true},description:'Linux/glibc Native memory attribution with snapshot/sampling/idle controls; not a memory-bound gate' }),
  'node-native-setup-smoke': nodeTask('test/qualification/native-setup/run.cjs', {args:['--quick'],timeoutMs:180000,evidence:'native',scheduling:{compiler:true},description:'Same-artifact Native setup attribution and module-reuse experiment smoke'}),
  'node-native-setup-profile': nodeTask('test/qualification/native-setup/run.cjs', {timeoutMs:660000,evidence:'external',scheduling:{compiler:true},description:'Sequential Native setup CPU/latency attribution at concurrency 1/8/16; local experiment'}),
  'node-native-setup-retention': nodeTask('test/qualification/native-setup/run.cjs', {args:['--retention'],timeoutMs:660000,evidence:'external',scheduling:{compiler:true},description:'Paired 180-second same-artifact module-reuse retention and idle control; not a leak-free gate'}),
  'node-saturation-smoke': nodeTask('test/qualification/saturation/run.cjs', {args:['--quick'],timeoutMs:180000,evidence:'native',scheduling:{compiler:true},description:'Production launcher saturation, retry rejection, cancellation and restart ownership on both targets; short retention control'}),
  'node-saturation-retention': nodeTask('test/qualification/saturation/run.cjs', {timeoutMs:660000,evidence:'external',scheduling:{compiler:true},description:'Production Node saturation and isolated fixed-cardinality retention comparison; local source evidence, no hosted claim'}),
  'node-composed-retention': nodeTask('test/qualification/saturation/run.cjs', {args:['--composed'],timeoutMs:660000,evidence:'external',scheduling:{compiler:true},description:'Fixed-key authenticated Native composition with observer-on/off and idle heap controls; investigation, not a leak-free gate'}),
  'stab03-installed': nodeTask('test/qualification/stab03/installed.cjs', {timeoutMs:1200000,evidence:'external',scheduling:{compiler:true},description:'JWT-02.3/STAB-03 exact-package Native composition matrix and generic consumer; no hosted claim'}),
  'crypto-mac-text-installed': nodeTask('test/crypto/mac03/installed.cjs', {timeoutMs:600000,evidence:'external',scheduling:{compiler:true},description:'MAC-03 exact tarball consumers and independent proof headers across four targets; no hosted claim'}),
  'crypto-mac-text-proof-contract': nodeTask('test/crypto/mac03/assert-proof.cjs', {evidence:'unit',description:'MAC-03 evidence binding, bounded redaction and unchanged Bearer proof controls'}),
  'crypto-mac-text-provider': nodeTask('test/crypto/assert-mac-text-provider.cjs', {timeoutMs:180000,evidence:'unit',description:'MAC provider precedence, secret snapshots, cleanup and cancellation'}),
  'crypto-request-signing': nodeTask('test/crypto/assert-request-signing.cjs', {
    timeoutMs: 180000, evidence: 'conformance', description: 'Request-time random handles and bound-secret text signing across four targets'
  }),
  'crypto-mac-text-conformance': nodeTask('test/crypto/assert-mac-text-conformance.cjs', {timeoutMs:180000,evidence:'conformance',description:'Exact-text MAC corpus across Node/Fastly Native/JavaScript dispatch'}),
  'crypto-mac-text-contract': nodeTask('test/crypto/assert-mac-text-contract.cjs', {
    description: 'MAC authoring, trusted dispatch bounds, status projection and explicit target admission'
  }),
  'crypto-mac-text-corpus': nodeTask('test/crypto/assert-mac-text-corpus.cjs', {
    description: 'MAC-00 reference-only HMAC text known answers, classification and bounded envelope evidence'
  }),
  'crypto-digest-text-contract': nodeTask('test/crypto/assert-digest-text-contract.cjs', {
    description: 'Exact-text digest admission, bounded failures, unavailable providers and cancellation'
  }),
  'jwt-fetched-jwks': nodeTask('test/jwt/assert-jwt-fetched-jwks.cjs', {
    timeoutMs: 180000, evidence: 'conformance', scheduling: { compiler: true },
    description: 'Fastly Native fixed-issuer key refresh, rotation and fail-closed admission'
  }),
  'jwt-status-token': nodeTask('test/jwt/assert-jwt-explicit-token.cjs', {
    args: ['--status'], timeoutMs: 240000, evidence: 'conformance', scheduling: { compiler: true },
    description: 'Verify a schema-bound token response after checking HTTP status on all four targets'
  }),
  'jwt-explicit-token': nodeTask('test/jwt/assert-jwt-explicit-token.cjs', {
    timeoutMs: 180000, evidence: 'conformance', scheduling: { compiler: true },
    description: 'Fetched compact JWT and request Bearer separation on Node and Fastly'
  }),
  'jwt-linked-schemas': nodeTask('test/jwt/assert-jwt-linked-schemas.cjs', {
    timeoutMs: 180000, evidence: 'conformance', scheduling: { compiler: true },
    description: 'Optional, ScalarRecord and JsonValue schemas beside a linked ES256 verifier on both Native hosts'
  }),
  'jwt-rs256': nodeTask('test/jwt/assert-jwt-rs256.cjs', {
    timeoutMs: 600000, evidence: 'conformance',
    description: 'RS256 issuance and verification through all four targets and normal CLI builds'
  }),
  'jwt02-runtime-boundaries': nodeTask('test/jwt/jwt02/boundaries.cjs', {
    evidence: 'conformance', timeoutMs: 180000, scheduling: { compiler: true },
    description: 'JWT-02.2 initializer failure/reentry, fixed allocator canaries and bounded crypto limits'
  }),
  'jwt02-native-composition': nodeTask('test/jwt/jwt02/composition.cjs', {
    evidence: 'conformance', timeoutMs: 300000, scheduling: { compiler: true },
    description: 'JWT-02.2 independent RS256/HMAC/schema and combined Native initialization and execution'
  }),
  'jwt-installed-workflow': nodeTask('test/jwt/assert-jwt-installed-workflow.cjs', {
    timeoutMs: 600000, evidence: 'external',
    description: 'JWT-01 exact installed signing/verification, rotation, cleanup and composition eligibility'
  }),
  'str02-installed': nodeTask('test/runtime/str02-installed.cjs', {
    timeoutMs: 300000, evidence: 'external',
    description: 'STR-02A exact installed Node JavaScript forwarding workflows and real incremental HTTP'
  }),
  'str02b-installed': nodeTask('test/runtime/str02-installed.cjs', {
    args:['--native'], timeoutMs:300000, evidence:'external',
    description:'STR-02B exact installed Node Native forwarding, emitted Wasm identity and real incremental HTTP'
  }),
  'native-lifecycle': nodeTask('test/runtime/assert-native-lifecycle.cjs', {
    timeoutMs: 120000, evidence: 'native', scheduling: { compiler: true },
    description: 'P09A host lifecycle bindings and shared Fastly/Node execution traces'
  }),
  'lifecycle-foundation': nodeTask('test/runtime/assert-lifecycle-foundation.cjs', {
    timeoutMs: 180000, evidence: 'native', scheduling: { compiler: true },
    description: 'P10 mixed effects, sequential cohorts, repeated sites, ctx.call and Router recovery with selected lifecycle services'
  }),
  'terminal-installed': nodeTask('test/qualification/terminal/installed.cjs', {
    timeoutMs: 600000, evidence: 'external', scheduling: { compiler: true },
    description: 'P10/P13 exact-tarball terminal consumers, controls and separately retained injected failures'
  }),
  'terminal-qualification-contract': nodeTask('test/qualification/terminal/assert-bundle.cjs', {
    description: 'P10/P13 evidence binding rejects changed artifacts and incomplete transport receipts'
  }),
  'lifecycle-foundation-installed': nodeTask('test/runtime/assert-lifecycle-foundation-installed.cjs', {
    timeoutMs: 360000, evidence: 'external', scheduling: { compiler: true },
    description: 'P14 source-free packed foundation compiler and driver replay outside the checkout'
  }),
  'resource-ownership-cost': nodeTask('test/performance/assert-resource-ownership-cost.cjs', {
    timeoutMs: 180000, evidence: 'native', scheduling: { compiler: true },
    description: 'P11A compiled ownership-only control, observer parity and mutation detection; no timing gate'
  }),
  'resource-ledger': nodeTask('test/runtime/assert-resource-ledger.cjs', {
    timeoutMs: 180000, evidence: 'native', scheduling: { compiler: true },
    description: 'P04 compiled bounded reservation, generation exhaustion, retained claims and protected cleanup kernel'
  }),
  'fastly-fetch-cohorts': nodeTask('test/provider/assert-fastly-fetch-cohorts.cjs', {
    timeoutMs: 240000, evidence: 'native', scheduling: { compiler: true },
    description: 'P07 complete bounded fetch lifecycle: cohorts, aliases, uploads, transfer and uncertainty'
  }),
  'fastly-forwarding-accounting': nodeTask('test/provider/assert-fastly-forwarding-accounting.cjs', {
    timeoutMs: 120000, evidence: 'native', scheduling: { compiler: true },
    description: 'P07 bounded forwarding profile, production ledger ownership and original-deadline qualification'
  }),
  'fastly-router-terminal': nodeTask('test/provider/assert-fastly-router-terminal.cjs', {
    timeoutMs: 180000, evidence: 'native', scheduling: { compiler: true },
    description: 'P16 bounded Router terminal handoff, sibling routes, rejection and lifecycle authority'
  }),
  'fastly-lifecycle': nodeTask('test/provider/assert-fastly-lifecycle.cjs', {
    timeoutMs: 150000, evidence: 'native', scheduling: { compiler: true },
    description: 'P03 structural Fastly lifecycle, compiled settlement and response authority'
  }),
  'fastly-forwarding-evidence': nodeTask('test/provider/assert-fastly-forwarding-evidence.cjs', { timeoutMs: 30000, description: 'Complete streamed forwarding provenance and failure-safe report/fixture cleanup' }),
  'fastly-incoming-body-forwarding': nodeTask('test/provider/assert-fastly-incoming-body-forwarding.cjs', {
    timeoutMs: 120000, evidence: 'native', scheduling: { compiler: true },
    description: 'FWD9-03 normal Native build, adversarial ABI matrix and optional pinned Viceroy wire qualification'
  }),
  'perf9-01b-measurements': nodeTask('test/performance/perf9/measure.cjs', {
    timeoutMs: 900000, evidence: 'external',
    description: 'PERF9-01B qualified Viceroy CPU/RSS, paired latency/throughput and bounded backpressure campaign'
  }),
  'perf9-01a-parity': nodeTask('test/performance/perf9/qualify.cjs', {
    timeoutMs: 300000, evidence: 'external',
    description: 'PERF9-01A pinned Rust/Pulse Fastly forwarding semantic parity; required Viceroy, no performance claim'
  }),
  'fwd9-03-installed': nodeTask('test/runtime/fwd9-03-installed.cjs', {
    timeoutMs: 600000, evidence: 'external',
    description: 'FWD9-03 exact packed Fastly Native workflow, independent limits, deadlines and required pinned Viceroy'
  }),
  'str02c-fastly-feasibility': nodeTask('test/provider/assert-fastly-incoming-body-feasibility.cjs', {
    timeoutMs: 90000, evidence: 'external',
    description: 'STR-02C pinned Viceroy ABI observations; not Pulse forwarding integration or live platform qualification'
  }),
  'str03a-generated-output': nodeTask('test/runtime/str03a-generated-output.cjs', {
    timeoutMs: 120000, evidence: 'native',
    description: 'STR-03A generated-output Native/JavaScript lowering, demand, cancellation, finite limits and normal build/dev HTTP'
  }),
  'str03c-bounded-transforms': nodeTask('test/runtime/str03c-bounded-transforms.cjs', {
    description: 'Finite UTF-8 transform Native/JavaScript ownership, bounds, demand and HTTP qualification',
    timeoutMs: 120000, evidence: 'native'
  }),
  'node-launcher': nodeTask('test/runtime/assert-node-launcher.cjs', { scheduling: { compiler: true }, timeoutMs: 180000, description: 'NODE-01 public Node launcher, budgets, readiness, drain and restart' }),
  'node01-installed': nodeTask('test/runtime/node01-installed.cjs', { scheduling: { compiler: true }, timeoutMs: 300000, description: 'NODE-01 exact installed public launcher acceptance' }),
  'str03b-installed': nodeTask('test/runtime/str03b-installed.cjs', {
    timeoutMs: 360000, evidence: 'external',
    description: 'STR-03B exact installed Node Native/JavaScript output, CLI, real sockets and controlled writer qualification'
  }),
  'str02b-node-native': nodeTask('test/runtime/str02b-node-native.cjs', {
    timeoutMs: 90000, evidence: 'native',
    description: 'STR-02B compiled Native forwarding, constant guest memory, HTTP cancellation and ticket fencing'
  }),
  'jwt-es256-signing': nodeTask('test/jwt/assert-jwt-es256-signing.cjs', {
    timeoutMs: 180000, evidence: 'conformance',
    description: 'ES256 private-key signing, independent verification, CLI build and failures on four targets'
  }),
  'crypto-rs256': nodeTask('test/crypto/assert-rs256.cjs', {
    timeoutMs: 180000, evidence: 'unit',
    description: 'RS256 independent interoperability, CRT consistency, malformed padding, bounds and cleanup'
  }),
  'crypto-es256-signing': nodeTask('test/crypto/assert-es256-signing.cjs', {
    timeoutMs: 180000, evidence: 'unit',
    description: 'RFC6979 signing vector, frame rejection and private material cleanup'
  }),
  'jwt-signing': nodeTask('test/jwt/assert-jwt-signing.cjs', {
    timeoutMs: 180000, evidence: 'conformance',
    description: 'Bounded HS256 issuance, independent verification, failures and redaction on four targets'
  }),
  'crypto-digest-text-conformance': nodeTask('test/crypto/assert-digest-text-conformance.cjs', {
    timeoutMs: 180000,
    evidence: 'conformance',
    description: 'Public exact-text SHA-256 vectors and byte bounds on four target/provider combinations'
  }),
  'crypto-digest-storage-conformance': nodeTask('test/crypto/assert-digest-storage-conformance.cjs', {
    timeoutMs: 180000,
    evidence: 'conformance',
    description: 'Pre-upload digest, S3 receipt and exact readback including schema-encoded text'
  }),
  'multifile-source-identity': nodeTask('test/crypto/assert-multifile-source-identity.cjs', {
    timeoutMs: 180000,
    evidence: 'conformance',
    description: 'Source-qualified effect and intrinsic identity, duplicate rejection and three-target multifile routing'
  }),
  'multifile-source-indexes': nodeTask('test/crypto/assert-multifile-source-identity.cjs', {
    args: ['--indexes-only'],
    description: 'Workspace-only source range, intrinsic and generated-call identity assertions'
  }),
  'text-capacity-conformance': nodeTask('test/crypto/assert-text-capacity.cjs', {
    timeoutMs: 180000,
    evidence: 'conformance',
    description: '2 MiB schema/storage boundaries, lower bindings, streamed failures and bounded Native memory'
  }),

  'reachable-graph': nodeTask('test/contracts/assert-reachable-graph-contract.cjs', {
    evidence: 'unit',
    timeoutMs: 120000,
    description: 'deterministic path-independent reachable graph'
  }),
  'project-modules': nodeTask('test/contracts/assert-project-modules.cjs', {
    evidence: 'unit',
    timeoutMs: 180000,
    description: 'recursive modules, handlers, Routers, cycles, and diagnostics'
  }),
  'npm-source-imports': nodeTask('test/contracts/assert-npm-source-imports.cjs', {
    evidence: 'native',
    timeoutMs: 180000,
    description: 'declared npm source exports, containment, attribution and Native handler/helper execution'
  }),
  'package-runtime': nodeTask('test/contracts/assert-package-runtime.cjs', { description: 'Generic trusted package Wasm ABI, host grants, private memory and cancellation' }),
  'external-lowerers': nodeTask('test/contracts/assert-external-lowerers.cjs', { evidence: 'native', timeoutMs: 180000, description: 'trusted external contracts, independent package versions, nested resolution and Native/JavaScript parity' }),
  'package-reachability': nodeTask('test/contracts/assert-package-reachability.cjs', {
    evidence: 'unit',
    timeoutMs: 240000,
    description: 'graph-selected package operations and native eligibility'
  }),
  'target-support': nodeTask('test/contracts/assert-target-support.cjs', {
    evidence: 'javascript',
    description: 'complete explicit Node JavaScript target support'
  }),
  'jwt-javascript-admission': nodeTask('test/jwt/assert-jwt-javascript-admission.cjs', {
    evidence: 'javascript',
    timeoutMs: 180000,
    description: 'JWT source admission, provider requirements and HS256/ES256 consumer execution'
  }),
  'arc01-installed': nodeTask('test/provider/arc01-installed.cjs', {
    timeoutMs: 360000, evidence: 'external',
    description: 'ARC-01 exact compiler-only, Node-only, Fastly-only and bundled CLI package isolation'
  }),
  'lifecycle-contract': nodeTask('test/contracts/assert-lifecycle-contract.cjs', {
    description: 'shared execution/HTTP semantics, strict symbolic bindings and deterministic dispatch plans'
  }),
  'resource-admission': nodeTask('test/contracts/assert-resource-admission.cjs', {
    description: 'heterogeneous resource profiles, cumulative allocation envelopes and whole-selection admission'
  }),
  'lifecycle-contract-installed': nodeTask('test/contracts/assert-lifecycle-contract-installed.cjs', {
    evidence: 'external', timeoutMs: 180000,
    description: 'packed lifecycle/resource planner replay from an offline installed consumer outside the checkout'
  }),
  'provider-toolchain': nodeTask('test/contracts/assert-provider-toolchain-boundary.cjs', {
    evidence: 'unit',
    description: 'exact compiler-to-provider toolchain invocation and result boundary'
  }),
  'crypto-runtime-builtin': vitestTask([
    path.join(wasmRoot, '..', 'packages/crypto/test/contract.test.ts'),
    path.join(wasmRoot, '..', 'packages/crypto/test/runtime-builtin.test.ts')
  ], {
    evidence: 'javascript',
    description: 'bounded HS256 verification through the selected Web Crypto runtime builtin'
  }),
  'crypto-native-guest-source': nodeTask('test/crypto/assert-crypto-native-guest-source.cjs', {
    evidence: 'native',
    timeoutMs: 240000,
    description: 'bounded first-party AssemblyScript HS256 in the selected primary Native module'
  }),
  'crypto-cross-target-conformance': nodeTask('test/crypto/assert-crypto-cross-target-conformance.cjs', {
    evidence: 'conformance',
    timeoutMs: 300000,
    isolatedArtifacts: true,
    description: 'shared HS256 corpus across Web Crypto and optimized Native guest source'
  }),
  'crypto-verification-seal': nodeTask('test/crypto/assert-crypto-phase-c-seal.cjs', {
    evidence: 'external',
    timeoutMs: 900000,
    isolatedArtifacts: true,
    description: 'Phase C crypto contract, shared conformance, real Fastly execution, redaction, impact, and deferred-work seal'
  }),
  'jwt-realization-integration': nodeTask('test/jwt/assert-jwt-realization-integration.cjs', {
    evidence: 'external',
    timeoutMs: 900000,
    isolatedArtifacts: true,
    description: 'exact JavaScript runtime-builtin and Native guest-source JWT realization integration'
  }),
  'jwt-d-seal': nodeTask('test/jwt/assert-jwt-phase-d-seal.cjs', {
    evidence: 'external',
    timeoutMs: 1200000,
    isolatedArtifacts: true,
    description: 'focused JWT API, semantics, composition, realization, redaction, and no-fallback Phase D seal'
  }),
  'jwt-native-reality': nodeTask('test/jwt/assert-jwt-native-reality.cjs', {
    evidence: 'external',
    timeoutMs: 1200000,
    isolatedArtifacts: true,
    description: 'shared JWT corpus through Local and real Fastly Native guest-source artifacts'
  }),
  'jwt-fail-closed-audit': nodeTask('test/jwt/assert-jwt-fail-closed-audit.cjs', {
    evidence: 'external',
    timeoutMs: 180000,
    isolatedArtifacts: true,
    description: 'JWT fail-closed order, redaction, error taxonomy, and exact-realization no-fallback audit'
  }),
  'jwt-e-seal': nodeTask('test/jwt/assert-jwt-phase-e-seal.cjs', {
    evidence: 'external',
    timeoutMs: 2400000,
    isolatedArtifacts: true,
    description: 'four-cell JWT corpus, focused and aggregate suites, artifact impact, report audit, and Phase E seal'
  }),
  'jwt-evidence-consolidation': nodeTask('test/jwt/assert-jwt-evidence-consolidation.cjs', {
    evidence: 'external',
    timeoutMs: 600000,
    isolatedArtifacts: true,
    description: 'A-E evidence hashes, current contracts, working-candidate identity, and frozen-release boundary'
  }),
  'jwt-impact-hardening': nodeTask('test/jwt/assert-jwt-impact-hardening.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    isolatedArtifacts: true,
    description: 'measured JavaScript, Native, guest-link, timing, dependency, and owned production-hardening assessment'
  }),
  'jwt-guest-link-suitability': nodeTask('test/jwt/assert-jwt-guest-link-production-suitability.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    isolatedArtifacts: true,
    description: 'A-E guest-link memory, reproducibility, privacy, and production-suitability reassessment'
  }),
  'jwt-asymmetric-recommendation': nodeTask('test/jwt/assert-jwt-asymmetric-algorithm-recommendation.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    isolatedArtifacts: true,
    description: 'equal-criteria ES256, RS256, and Ed25519 recommendation across five targets'
  }),
  'jwt-final-proof-seal': nodeTask('test/jwt/assert-jwt-final-proof-seal.cjs', {
    evidence: 'external',
    timeoutMs: 600000,
    isolatedArtifacts: true,
    description: 'A-F artifact, target, realization, memory, impact, version, and handoff seal'
  }),
  'jwt-es256-contract-freeze': nodeTask('test/jwt/assert-jwt-es256-contract-freeze.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    isolatedArtifacts: true,
    description: 'G0 exact ES256 source closure, dependency probe, private frame, guest, crypto, and JWT contract freeze'
  }),
  'crypto-es256-guest': nodeTask('test/crypto/assert-crypto-es256-guest.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    isolatedArtifacts: true,
    description: 'G1 exact standalone ES256 guest, frame validation, vector corpus, memory audit, and package prebuilt'
  }),
  'crypto-es256-guest-link': nodeTask('test/crypto/assert-crypto-es256-guest-link.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    isolatedArtifacts: true,
    description: 'G2 exact ES256 guest planning, materialization, static link, memory audit, Node reality, and fail-closed diagnostics'
  }),
  'jwt-es256-composition': nodeTask('test/jwt/assert-jwt-es256-composition.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    isolatedArtifacts: true,
    description: 'G3 crypto-owned ES256 composition, bounded JWK/JWKS normalization, shared corpus, Native execution, and fail-closed evidence'
  }),
  'jwt-es256-cross-target': nodeTask('test/jwt/assert-jwt-es256-cross-target.cjs', {
    evidence: 'external',
    timeoutMs: 2400000,
    isolatedArtifacts: true,
    description: 'G4 shared ES256 corpus across Node JavaScript and exact default/size Node/Fastly Native artifacts under an inspected Fastly local execution engine'
  }),
  'jwt-es256-six-cell': nodeTask('test/jwt/assert-jwt-es256-six-cell.cjs', {
    evidence: 'external',
    timeoutMs: 3000000,
    isolatedArtifacts: true,
    description: 'H4 frozen ES256 corpus across Node/Fastly JavaScript and exact default/size Node/Fastly Native artifacts'
  }),
  'jwt-es256-final-seal': nodeTask('test/jwt/assert-jwt-es256-final-seal.cjs', {
    evidence: 'external',
    timeoutMs: 7200000,
    isolatedArtifacts: true,
    description: 'G5 ES256 source reproduction, final memory and artifact audit, hardening ledger, aggregate validation, and independent readiness seal'
  }),
  'node-router-context-parity': nodeTask('test/contracts/assert-node-router-context-parity.cjs', {
    evidence: 'conformance',
    timeoutMs: 180000,
    description: 'native and JavaScript Node HTTP-boundary parity'
  }),
  'catalog-router-parity': nodeTask('test/contracts/assert-catalog-router-parity.cjs', {
    evidence: 'conformance',
    timeoutMs: 300000,
    description: 'Catalog original verb probe and 14 mutation routes across Node/Fastly Native/JavaScript'
  }),
  'effect-collection-providers': nodeTask('test/runtime/assert-effect-collection-providers.cjs', {
    evidence: 'conformance', timeoutMs: 180000, description: 'schema-bound bounded collection parity on four explicit targets'
  }),
  'native-context-primitives': nodeTask('test/runtime/assert-native-context-primitives.cjs', { evidence: 'conformance', timeoutMs: 300000, description: 'bounded UTF-8 and execution-owned numeric workspace parity and rejection' }),
  'context-native-proof': nodeTask('test/runtime/assert-context-native-proof.cjs', { evidence: 'native', timeoutMs: 300000, description: 'actual and capacity-bound context query-to-citation Native proof' }),
  'binary-resource-execution': nodeTask('test/runtime/assert-binary-resource-execution.cjs', { evidence: 'conformance', timeoutMs: 300000, description: '07B generic four-target resource matrix, callable backing deduplication, reachability and source-deleted closure' }),
  'effect-collections': nodeTask('test/runtime/assert-effect-collections.cjs', {
    evidence: 'conformance', timeoutMs: 180000, description: 'bounded dynamic collection ownership and JS/Native parity'
  }),
  'javascript-effect-adapter': nodeTask('test/contracts/assert-javascript-effect-adapter.cjs', {
    evidence: 'javascript',
    timeoutMs: 180000,
    description: 'request-owned JavaScript effects and keyed parallelism'
  }),
  'fetch-projections-request-bodies': nodeTask('test/contracts/assert-fetch-projections-request-bodies.cjs', {
    evidence: 'conformance',
    scheduling: { compiler: true },
    timeoutMs: 360000,
    description: 'bounded fetch projections and request body ownership'
  }),
  'config-secrets-kv-redaction': nodeTask('test/contracts/assert-config-secrets-kv-redaction.cjs', {
    evidence: 'conformance',
    timeoutMs: 180000,
    description: 'binding isolation and secret-safe observations'
  }),
  'schema-registry': nodeTask('test/contracts/assert-schema-registry.cjs', {
    evidence: 'unit',
    timeoutMs: 120000,
    description: 'pulse.schema registry and semantic trace contracts'
  }),
  // Fast selection only; full profiles already exercise this proof in schema-codecs.
  'schema-codecs-smoke': nodeTask('test/contracts/assert-schema-codecs-smoke.cjs', {
    evidence: 'conformance',
    timeoutMs: 60000,
    description: 'one-compile schema smoke with strict boundaries and cross-target parity'
  }),
  // Opt-in experiment; production does not apply this dependency patch.
  'schema-cache-arena': nodeTask('test/contracts/assert-schema-cache-arena.cjs', {
    evidence: 'conformance', timeoutMs: 180000,
    description: 'pinned json-as disabled arena removal and enabled artifact equivalence'
  }),
  'schema-codecs': nodeTask('test/contracts/assert-schema-codecs.cjs', {
    evidence: 'conformance',
    timeoutMs: 240000,
    description: 'cross-target rich schema codecs and four JSON boundaries'
  }),
  'schema-kv-parity': nodeTask('test/contracts/assert-schema-kv-parity.cjs', {
    evidence: 'conformance',
    timeoutMs: 240000,
    description: 'strict schema and conditional KV public consumer parity'
  }),
  'time-consumer': nodeTask('test/contracts/assert-time-consumer.cjs', {
    evidence: 'conformance', timeoutMs: 240000,
    description: 'public time package consumer, target inspection and builds'
  }),
  'time-conformance': nodeTask('test/contracts/assert-time-conformance.cjs', {
    evidence: 'conformance', timeoutMs: 120000,
    description: 'provider-owned wall time, UTC, failures and four-mode parity'
  }),
  'application-errors': nodeTask('test/contracts/assert-application-errors.cjs', {
    evidence: 'conformance', timeoutMs: 240000,
    description: 'public schema and JWT application error recovery across targets'
  }),
  'application-error-boundaries': nodeTask('test/runtime/assert-application-error-boundaries.cjs', {
    evidence: 'conformance', timeoutMs: 120000,
    description: 'Native failed continuation settlement and terminal failure boundaries'
  }),
  'node-cross-target-conformance': nodeTask('test/contracts/assert-node-cross-target-conformance.cjs', {
    evidence: 'conformance',
    timeoutMs: 240000,
    description: 'Node native and JavaScript semantic conformance corpus'
  }),
  'grip-cross-target-conformance': nodeTask('test/contracts/assert-grip-cross-target-conformance.cjs', {
    evidence: 'conformance',
    timeoutMs: 300000,
    description: 'GRIP framing and broadcast conformance corpus'
  }),
  'four-mode-conformance': nodeTask('test/contracts/assert-four-mode-conformance.cjs', {
    evidence: 'conformance',
    timeoutMs: 300000,
    isolatedArtifacts: true,
    description: 'Node/Fastly Native/JavaScript semantic parity and target integrity'
  }),
  'ast02d-installed': nodeTask('test/assets/ast02d-installed.cjs', { scheduling: { compiler: true }, timeoutMs: 300000, description: 'AST-02D isolated installed Native embedded blobs on Node and Fastly ABI fixtures' }),
  'assets-native-embedded': nodeTask('test/assets/assert-native-embedded.cjs', { scheduling: { compiler: true }, timeoutMs: 90000, description: 'AST-02D Native embedded manifest admission and binary HTTP semantics' }),
  'ast02b-installed': nodeTask('test/assets/ast02b-installed.cjs', {
    timeoutMs: 180000, evidence: 'external',
    description: 'Isolated exact-tarball embedded Assets manifest, HTTP and type acceptance'
  }),
  'ast01-installed': nodeTask('test/assets/ast01-installed.cjs', {
    timeoutMs: 180000, evidence: 'external',
    description: 'AST-01 exact Assets/S3 tarball dependency, public helper and signature compatibility'
  }),
  'assets-javascript-runtime': vitestTask([
    path.join(wasmRoot, '..', 'packages/assets/test/sigv4.test.ts'),
    path.join(wasmRoot, '..', 'packages/assets/test/embedded.test.ts'),
    path.join(wasmRoot, '..', 'packages/assets/test/javascript-runtime.test.ts'),
    path.join(wasmRoot, '..', 'packages/jwt/test/provider-runtime.test.ts'),
    path.join(wasmRoot, '..', 'packages/jwt/test/sign.test.ts'),
    path.join(wasmRoot, '..', 'packages/runtime/test/package-runtime.test.ts')
  ], {
    evidence: 'javascript',
    description: 'request-bound package bridges and Assets/JWT JavaScript runtime'
  }),
  'logging-runtime': nodeTask('test/contracts/assert-logging-runtime.cjs', {
    evidence: 'javascript',
    description: 'synchronous JavaScript logging threshold, redaction, and containment'
  }),

  'canonical-api-lowering': nodeTask('test/lowering/assert-canonical-api-lowering.cjs', {
    evidence: 'native',
    description: 'canonical application continuation lowering'
  }),
  'canonical-native-plan': nodeTask('test/lowering/assert-canonical-native-plan.cjs', {
    evidence: 'native',
    timeoutMs: 60000,
    description: 'deterministic provider-neutral native plan'
  }),
  'bounded-app-logic': nodeTask('test/lowering/assert-bounded-app-logic.cjs', {
    evidence: 'conformance',
    timeoutMs: 180000,
    description: 'literal-capped pure loops, string trim, target parity and pre-write failure containment'
  }),
  'bounded-read-loops': nodeTask('test/lowering/assert-bounded-read-loops.cjs', {
    evidence: 'conformance',
    timeoutMs: 180000,
    description: 'bounded read loop admission, target parity, invocation lifecycle, cumulative budgets and Native memory containment'
  }),
  'bounded-loop-helpers': nodeTask('test/lowering/assert-loop-helpers.cjs', {
    evidence: 'conformance',
    timeoutMs: 180000,
    description: 'read-only shared helpers in bounded loops, frame reset, target parity and continuation isolation'
  }),
  'compiler-efficiency-p02': nodeTask('test/runtime/compiler-efficiency/p02-memory-trace.cjs', {
    evidence: 'native',
    timeoutMs: 300000,
    description: 'S01 synthetic request memory, isolated compiler RSS, generated-source and optimized-Wasm attribution'
  }),
  'compiler-phases-o03': nodeTask('test/runtime/compiler-efficiency/o03-compiler-phases.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    description: 'O-03 serial compiler phase CPU/wall/RSS attribution with exact production Wasm parity'
  }),
  'copy-chain-o04': nodeTask('test/runtime/compiler-efficiency/o04-copy-chain.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    description: 'O-04 schema copy-chain allocation attribution and owned-string parser reproducer'
  }),
  'parser-copy-o05': nodeTask('test/runtime/compiler-efficiency/o05-parser-copy.cjs', {
    evidence: 'external',
    timeoutMs: 600000,
    description: 'O-05 paired parser, schema, ownership, charge and copy-removal evidence'
  }),
  'memory-qualification-o06': nodeTask('test/runtime/compiler-efficiency/o06-memory-qualification.cjs', {
    evidence: 'external',
    timeoutMs: 1200000,
    description: 'O-06 independent builds and alternating fresh-process memory/runtime qualification'
  }),
  'effect-retention-mem02': nodeTask('test/runtime/compiler-efficiency/mem02-effect-retention.cjs', {
    evidence: 'external',
    timeoutMs: 120000,
    description: 'MEM02 effect and continuation retention, weak reachability, lifecycle and request-disposal evidence'
  }),
  'fastly-kv-quote-reuse-mem12': nodeTask('test/provider/assert-fastly-read-temporaries-mem11.cjs', {
    args: ['--quote-reuse'], evidence: 'external', timeoutMs: 1200000,
    description: 'MEM12 paired Fastly KV quoting allocation and direct Viceroy evidence'
  }),
  'fastly-read-temporaries-mem11': nodeTask('test/provider/assert-fastly-read-temporaries-mem11.cjs', {
    evidence: 'external', timeoutMs: 1200000,
    description: 'MEM11 paired Fastly read allocation attribution and direct Viceroy regression evidence'
  }),
  'fastly-allocator-mem10': nodeTask('test/provider/assert-fastly-allocator-mem10.cjs', {
    evidence: 'external',
    timeoutMs: 1200000,
    description: 'MEM10 uninstrumented Fastly allocator build, capacity and direct Viceroy evidence'
  }),
  'payload-retention-mem08': nodeTask('test/runtime/compiler-efficiency/mem08-payload-retention.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    description: 'MEM08 Node payload heap snapshots and Fastly allocator/root retention evidence'
  }),
  'compiler-efficiency-p03': nodeTask('test/runtime/compiler-efficiency/p03-parity-stress.cjs', {
    evidence: 'conformance',
    timeoutMs: 300000,
    description: 'S02 frozen synthetic results, effect order, continuation and budget oracles across Native targets'
  }),
  'compiler-handler-boundary-b01': nodeTask('test/runtime/compiler-efficiency/b01-handler-boundary.cjs', {
    evidence: 'external',
    timeoutMs: 120000,
    description: 'B01/B02 Router-to-Native ownership and 1/8/32-handler boundary controls'
  }),
  'compiler-handler-cost-b02': nodeTask('test/runtime/compiler-efficiency/b02-handler-cost.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    description: 'B02 paired terminal-route structure, compile cost and exact execution/budget evidence against a restored base checkout'
  }),
  'compiler-handler-functions-b03': nodeTask('test/runtime/compiler-efficiency/b03-handler-functions.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    description: 'B03 final-Wasm handler ownership, 1/8/32 scaling, serial compile and isolated cold-load proof under default and bounded-size modes'
  }),
  'middleware-sharing-mw01': nodeTask('test/runtime/compiler-efficiency/mw01-middleware.cjs', {
    evidence: 'external', timeoutMs: 120000,
    description: 'MW-01 tiny effectful middleware sharing, scoped admission, retained Wasm and terminal-next proof'
  }),
  'middleware-sharing-mw02': nodeTask('test/runtime/compiler-efficiency/mw02-middleware.cjs', {
    evidence: 'external', timeoutMs: 120000,
    description: 'MW-02 shared time/digest middleware with bounded pure loops, schema values and retained Wasm proof'
  }),
  'shared-stage-o19': nodeTask('test/runtime/compiler-efficiency/o19-production-stage.cjs', {
    timeoutMs: 180000,
    description: 'O-19 production stage ownership, fallback, multiple families and cross-target execution'
  }),
  'reusable-stage-o18': nodeTask('test/runtime/compiler-efficiency/o18-reusable-stage.cjs', {
    evidence: 'external',
    timeoutMs: 360000,
    description: 'O-18 paired 1/2/16 production shared-stage, final-Wasm attribution, re-entry and runtime semantics'
  }),
  'shared-history-helper-o25': nodeTask('test/runtime/compiler-efficiency/o25-helper-unblocked.cjs', {
    evidence: 'external',
    timeoutMs: 180000,
    description: 'O-25 retained Native history helper at 1/2/16 callers, final-Wasm attribution and Native/JavaScript semantics'
  }),
  'compiler-schema-cost-sc01': nodeTask('test/runtime/compiler-efficiency/sc01-schema-cost.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    description: 'SC01 serial 1/8/32-schema compile costs, stage attribution and optimized unreferenced-ID dispatch proof'
  }),
  'compiler-generated-census-gen01': nodeTask('test/runtime/compiler-efficiency/gen01-census.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    description: 'GEN01 complete generated-source partition and isolated Fastly compiler/Wasm costs across independent schema, route and effect axes'
  }),
  'generated-source-census-o07': nodeTask('test/runtime/compiler-efficiency/o07-generated-source.cjs', {
    evidence: 'external',
    timeoutMs: 120000,
    description: 'O-07 current generated-source owner, declaration, family and effect-site census without an optimizer compile'
  }),
  'fastly-driver-behavior-o09': nodeTask('test/runtime/compiler-efficiency/o09-driver-behavior.cjs', {
    evidence: 'native', timeoutMs: 240000,
    description: 'O09 Fastly error driver settlement, ticket freshness and error-priority fixture'
  }),
  'optimized-wasm-census-o08': nodeTask('test/runtime/compiler-efficiency/o08-wasm-census.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    description: 'O-08 optimized code/data, function and direct-call census with byte-exact names companions and matched Fastly error-driver controls'
  }),
  'compiler-retention-cost-t01': nodeTask('test/runtime/compiler-efficiency/t01-retention-cost.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    description: 'T01 serial retention batching cost and byte-exact optimized Wasm comparisons'
  }),
  'compiler-guest-link-evidence': nodeTask('test/runtime/compiler-efficiency/guest-link-evidence.cjs', {
    evidence: 'external', timeoutMs: 300000,
    description: 'opt-in guest-linked JWT startup, execution, memory observations and audit identity evidence'
  }),
  'compiler-bounded-merging': nodeTask('test/runtime/compiler-efficiency/bounded-merging.cjs', {
    evidence: 'external',
    timeoutMs: 600000,
    description: 'opt-in bounded Binaryen merging proof: serial cold builds, function shape, exact semantic parity and execution costs'
  }),
  'logging-lowering': nodeTask('test/lowering/assert-logging-lowering.cjs', {
    evidence: 'native',
    timeoutMs: 120000,
    description: 'Native logging pruning, hashing, host ABI, and execution'
  }),
  'canonical-router-lowering': nodeTask('test/lowering/assert-canonical-router-lowering.cjs', {
    evidence: 'native',
    timeoutMs: 180000,
    description: 'mounted Router topology and continuation lowering'
  }),
  'router-selected-groups': nodeTask('test/lowering/assert-router-selected-groups.cjs', {
    evidence: 'native', description: 'Static selected mounts: exclusion, suspension, errors and native continuation edges', timeoutMs: 180000
  }),
  'canonical-router-terminal-middleware': nodeTask('test/lowering/assert-canonical-router-terminal-middleware.cjs', {
    evidence: 'native',
    timeoutMs: 240000,
    description: 'terminal middleware and error-lane convergence'
  }),
  'json-as-compatibility': nodeTask('test/lowering/assert-json-as-compatibility.cjs', {
    evidence: 'native',
    timeoutMs: 120000,
    description: 'pinned json-as transform and Pulse semantic guards'
  }),
  'entities-envelope-feasibility': nodeTask('test/entities/assert-entities-envelope-feasibility.cjs', {
    evidence: 'native',
    timeoutMs: 120000,
    description: 'I0 bounded raw-envelope, terminal intrinsic, and first-party embedded schema-codec architecture freeze'
  }),
  'events-contract-feasibility': nodeTask('test/events/assert-events-contract-feasibility.cjs', {
    evidence: 'external',
    timeoutMs: 180000,
    isolatedArtifacts: true,
    description: 'repository-only event normalization and conditional Native entry evidence'
  }),
  'events-results': nodeTask('test/events/assert-events-results.cjs', {
    evidence: 'conformance', timeoutMs: 240000, isolatedArtifacts: true,
    description: 'shared route/event schemas, typed return parity, suspension, result bounds and detached instance reuse'
  }),
  'events-static-topology': nodeTask('test/events/assert-events-static-topology.cjs', {
    evidence: 'external',
    timeoutMs: 180000,
    isolatedArtifacts: true,
    description: 'root-only static Pulse event extraction, canonical handler identity, deterministic catalog, and fail-closed source shapes'
  }),
  'events-javascript-runtime': nodeTask('test/events/assert-events-javascript-runtime.cjs', {
    evidence: 'external',
    timeoutMs: 180000,
    isolatedArtifacts: true,
    description: 'transport-free schema-bound JavaScript event execution, exact selection, isolated context, containment, and HTTP non-regression'
  }),
  'events-emit-javascript': nodeTask('test/events/assert-events-emit-javascript.cjs', {
    evidence: 'external',
    timeoutMs: 180000,
    isolatedArtifacts: true,
    description: 'schema-bound one-way JavaScript ctx.emit effects, bounded acceptance, parallelism, redaction, cancellation, and no-loopback evidence'
  }),
  'events-native-runtime': nodeTask('test/events/assert-events-native-runtime.cjs', {
    evidence: 'external',
    timeoutMs: 240000,
    isolatedArtifacts: true,
    description: 'provider-neutral Native event dispatcher, schema payload handles, effect resume, conditional ABI, and event-only/mixed artifact evidence'
  }),
  'events-node-reference': nodeTask('test/events/assert-events-node-reference.cjs', {
    evidence: 'external',
    timeoutMs: 240000,
    isolatedArtifacts: true,
    description: 'Node JavaScript/Native event ingress and acceptance parity, FIFO bounds, cancellation, failure categories, isolation, and no-loopback evidence'
  }),
  'events-conformance': nodeTask('test/events/assert-events-conformance.cjs', {
    evidence: 'conformance',
    timeoutMs: 300000,
    isolatedArtifacts: true,
    description: 'canonical event corpus across Node JavaScript and Native covering bounded ingress, emit acceptance, containment, isolation, completion, and the absent reflexive call surface'
  }),
  'events-cli-workflow': nodeTask('test/events/assert-events-cli-workflow.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    isolatedArtifacts: true,
    description: 'event-aware project harness, inspection, packaging, Node JavaScript/Native workflow, and exact Fastly fail-closed eligibility'
  }),
  'events-candidate-seal': nodeTask('test/events/assert-events-candidate-seal.cjs', {
    evidence: 'external',
    timeoutMs: 600000,
    isolatedArtifacts: true,
    description: 'EV9 event-facing packages, deterministic tarballs, offline clean consumer, documentation, and blocker seal'
  }),
  'entities-contracts': nodeTask('test/entities/assert-entities-contracts.cjs', {
    evidence: 'unit',
    description: 'Entities versions, bounded normalizers, deterministic identities, and trusted compile-time package boundary'
  }),
  'entities-schema-bridge': nodeTask('test/entities/assert-entities-schema-bridge.cjs', {
    evidence: 'unit',
    timeoutMs: 120000,
    description: 'I3 request-bound declared-schema codec bridge, immutable values, semantic traces, and negative authority surface'
  }),
  'entities-javascript-runtime': vitestTask([
    path.join(wasmRoot, '..', 'packages/entities/test/javascript-runtime.test.ts')
  ], {
    evidence: 'javascript',
    description: 'I4 real package dispatch, JSON-RPC framing, redaction, notification acknowledgement, and catalog identity'
  }),
  'entities-json-rpc-corpus': nodeTask('test/entities/assert-entities-json-rpc-corpus.cjs', {
    evidence: 'unit',
    description: 'I4 production scanner parity with the frozen bounded positive and negative envelope corpus'
  }),
  'entities-package-owned-lowering': nodeTask('test/entities/assert-entities-package-owned-lowering.cjs', {
    evidence: 'unit',
    description: 'I2 first-party static extraction, terminal intrinsic, schema linkage, and fail-closed lowerer boundary'
  }),
  'entities-catalog': nodeTask('test/entities/assert-entities-catalog.cjs', {
    evidence: 'unit',
    description: 'deterministic entity catalog, eligible-target truth, and current product status'
  }),
  'entities-inspection': nodeTask('test/entities/assert-entities-inspection.cjs', {
    evidence: 'unit',
    timeoutMs: 120000,
    description: 'canonical project and pulse inspect declarations, redacted handler effects, I9 target evidence, and deterministic build artifacts'
  }),
  'entities-orchestration-demo': nodeTask('test/entities/assert-entities-orchestration-demo.cjs', {
    evidence: 'unit',
    timeoutMs: 180000,
    description: 'I10 external tools facade over static catalog discovery, governed JSON-RPC calls, backend fetch, and Native artifact inspection'
  }),
  'entities-cross-target': nodeTask('test/entities/assert-entities-cross-target.cjs', {
    evidence: 'external',
    timeoutMs: 600000,
    isolatedArtifacts: true,
    description: 'I9 shared Entities corpus across Node/Fastly JavaScript/Native under pinned Viceroy'
  }),
  'entities-candidate-seal': nodeTask('test/entities/assert-entities-candidate-seal.cjs', {
    evidence: 'external',
    timeoutMs: 600000,
    isolatedArtifacts: true,
    description: 'I11 unassigned candidate package, tarball, clean-consumer, deterministic-catalog, legal/dependency, and blocker seal'
  }),
  'entities-managed-handler': nodeTask('test/entities/assert-entities-managed-handler.cjs', {
    evidence: 'native',
    timeoutMs: 120000,
    description: 'I5 reachable pure managed-handler IR, schema-bound input/result adoption, and fail-closed source diagnostics'
  }),
  'entities-managed-handler-effects': vitestTask([
    path.join(wasmRoot, 'test/entities/managed-handler-effects.test.ts')
  ], {
    evidence: 'native',
    description: 'I6 reachable managed-handler effects, package operations, exact provider requirements, and selected Node execution'
  }),
  'fastly-entities-native-workflow': nodeTask('test/provider/assert-fastly-entities-native-workflow.cjs', {
    evidence: 'native', timeoutMs: 240000,
    description: 'ordinary Fastly Native Entities lifecycle and exact emitted artifact execution; optional explicit Viceroy replay'
  }),
  'entities-hardening': nodeTask('test/entities/assert-entities-hardening.cjs', {
    evidence: 'native', timeoutMs: 240000,
    description: 'ordinary four-mode Entities nested schemas, failures, selection, completion, bounds, redaction and honest Native eligibility'
  }),
  'entities-node-native-workflow': nodeTask('test/entities/assert-entities-node-native-workflow.cjs', {
    evidence: 'native', timeoutMs: 180000,
    description: 'ordinary Node Native Entities guest compilation, artifact execution, test and live development lifecycle'
  }),
  'entities-native-runtime': nodeTask('test/entities/assert-entities-native-runtime.cjs', {
    evidence: 'native',
    timeoutMs: 180000,
    description: 'I7 package-owned bounded Native scanner, schema codecs, static dispatcher, managed effects, exact framing, and zero JavaScript fallback'
  }),
  'guest-link-package': nodeTask('test/guest-link/assert-guest-link-package.cjs', {
    evidence: 'native',
    timeoutMs: 120000,
    isolatedArtifacts: true,
    description: 'production guest-unit validation, materialization, composition, optimization, and audit'
  }),
  'guest-link-materialization-stage': nodeTask('test/guest-link/assert-b2-materialization-stage.cjs', {
    evidence: 'native',
    timeoutMs: 120000,
    isolatedArtifacts: true,
    description: 'guest-link-owned synchronized unit planning, lazy materialization, and fail-closed final handoff'
  }),
  'guest-link-audit-diagnostics': nodeTask('test/guest-link/assert-b3-audit-diagnostics.cjs', {
    evidence: 'native',
    timeoutMs: 120000,
    isolatedArtifacts: true,
    description: 'secret-safe guest-link provenance plus stable hard-failure diagnostic matrix'
  }),
  'guest-link-b-seal': nodeTask('test/guest-link/assert-phase-b-seal.cjs', {
    evidence: 'external',
    timeoutMs: 600000,
    isolatedArtifacts: true,
    description: 'Phase B aggregate replay, exact Node/Fastly reality, release membership, documentation, and impact seal'
  }),
  'assets-lowering-plan': nodeTask('test/assert-assets-lowering-plan.cjs', {
    evidence: 'native',
    description: 'Assets facade lowering plan'
  }),
  'assets-package-owned-lowering': nodeTask('test/assets/assert-assets-package-owned-lowering.cjs', {
    evidence: 'native',
    description: 'Assets package-owned lowerer'
  }),
  'grip-package-owned-lowering': nodeTask('test/library/assert-grip-package-owned-lowering.cjs', {
    evidence: 'native',
    description: 'GRIP package-owned lowerer'
  }),
  'jwt-package-owned-lowering': nodeTask('test/jwt/assert-jwt-package-owned-lowering.cjs', {
    evidence: 'native',
    description: 'JWT package-owned lowerer, provider requirements, and crypto demand'
  }),

  'continuation-registry': nodeTask('test/runtime/assert-continuation-registry.cjs', {
    evidence: 'unit',
    description: 'continuation state, expiry, and resume guards'
  }),
  'canonical-api-runtime': nodeTask('test/runtime/assert-canonical-api-runtime.cjs', {
    evidence: 'native',
    timeoutMs: 60000,
    description: 'canonical application runtime effects and continuations'
  }),
  'request-budget-transport': nodeTask('test/runtime/request-budget-transport.cjs', {
    evidence: 'conformance',
    timeoutMs: 180000,
    description: 'shared request deadline across S3 preparation and Node HTTP body admission'
  }),
  'http-input-outcomes': nodeTask('test/runtime/http-input-outcomes.cjs', {
    evidence: 'conformance',
    timeoutMs: 180000,
    description: 'strict bounded UTF-8 and buffered HTTP denial/uncertainty on selected adapters'
  }),
  'canonical-opaque-node-emission': nodeTask('test/runtime/assert-canonical-opaque-passthrough.cjs', {
    evidence: 'native',
    description: 'opaque body ownership and repeated Node headers'
  }),
  'grip-terminal': nodeTask('test/package/assert-grip-terminal.cjs', {
    evidence: 'native', timeoutMs: 180000, scheduling: { compiler: true },
    description: 'Experimental GRIP terminal facade, shared service, omission and type boundaries'
  }),
  'grip-package-runtime': nodeTask('test/package/assert-grip-package-runtime.cjs', {
    evidence: 'native',
    timeoutMs: 240000,
    description: 'GRIP package build and canonical runtime'
  }),

  'cli-command-spec': nodeTask('test/cli/assert-cli-command-spec.cjs', {
    evidence: 'cli',
    description: 'public parser, help, aliases, and positionals'
  }),
  'cli-init-workflow': nodeTask('test/cli/assert-cli-init-workflow.cjs', {
    evidence: 'cli',
    timeoutMs: 300000,
    description: 'deterministic conventional project creation'
  }),
  'cli-harness-workflow': nodeTask('test/cli/assert-cli-harness-workflow.cjs', { evidence: 'cli', timeoutMs: 180000, description: 'Bounded redacted authored harness mismatches in source and packed CLI output' }),
  'cli-project-workflow': nodeTask('test/cli/assert-cli-project-workflow.cjs', {
    evidence: 'cli',
    timeoutMs: 180000,
    description: 'doctor, test, inspect, compile, and build workflow'
  }),
  'cli-expansion-doctor': nodeTask('test/cli/assert-cli-expansion-doctor.cjs', {
    evidence: 'cli',
    timeoutMs: 60000,
    description: 'bounded repeated-owner, retained-stage and missed-sharing doctor diagnostics'
  }),
  'cli-project-guards': nodeTask('test/cli/assert-cli-project-guards.cjs', {
    evidence: 'cli',
    timeoutMs: 180000,
    description: 'output containment, redaction, and provider truth guards'
  }),
  'cli-fixture-state-workflow': nodeTask('test/cli/assert-cli-fixture-state-workflow.cjs', { evidence: 'cli', timeoutMs: 120000, description: 'Fastly exact Native fixture state lifetime and startup/reload evidence' }),
  'cli-dev-workflow': nodeTask('test/cli/assert-cli-dev-workflow.cjs', {
    evidence: 'cli',
    timeoutMs: 60000,
    description: 'Node and Fastly development lifecycle'
  }),
  'cli-schema-json-workflow': nodeTask('test/cli/assert-cli-schema-json-workflow.cjs', {
    evidence: 'cli',
    timeoutMs: 180000,
    description: 'schema compile, execution, diagnostics, and reload'
  }),
  'cli-diagnostics': nodeTask('test/cli/assert-cli-diagnostics.cjs', {
    evidence: 'cli',
    timeoutMs: 120000,
    description: 'stable diagnostics, remediation, and exit policy'
  }),

  'provider-fastly-package': nodeTask('test/provider/assert-fastly-package.cjs', {
    evidence: 'providers',
    timeoutMs: 180000,
    description: 'Fastly package API and native target'
  }),
  'provider-packages': nodeTask('test/provider/assert-provider-packages.cjs', {
    evidence: 'providers',
    description: 'Node and Fastly driver shape, capability truth, and conformance import ownership'
  }),
  'provider-fastly-apps': nodeTask('test/provider/assert-fastly-apps.cjs', {
    evidence: 'providers',
    description: 'Fastly config, secret, KV, fetch, and redaction'
  }),
  'canonical-grip-fastly': nodeTask('test/provider/assert-fastly-grip-canonical.cjs', {
    evidence: 'providers',
    timeoutMs: 240000,
    description: 'canonical GRIP Fastly realization'
  }),
  'fastly-cli-gate-surface': nodeTask('test/provider/assert-fastly-cli-gate-surface.cjs', {
    evidence: 'providers',
    description: 'Fastly CLI discovery and compute delegation'
  }),
  'fastly-javascript-packaging': nodeTask('test/provider/assert-fastly-javascript-packaging.cjs', {
    evidence: 'providers',
    timeoutMs: 180000,
    description: 'deterministic target-correct Fastly JavaScript source package'
  }),
  'fastly-javascript-runtime': nodeTask('test/provider/assert-fastly-javascript-runtime.cjs', {
    evidence: 'providers',
    timeoutMs: 180000,
    description: 'Fastly JavaScript lifecycle, provider capabilities, package effects, and cleanup'
  }),
  'fastly-javascript-es256': nodeTask('test/provider/assert-fastly-javascript-es256.cjs', {
    evidence: 'external',
    timeoutMs: 600000,
    isolatedArtifacts: true,
    description: 'Fastly JavaScript Web Crypto ES256 corpus in generated runtime Wasm under Viceroy'
  }),
  'fastly-javascript-tooling': nodeTask('test/provider/assert-fastly-javascript-tooling.cjs', {
    evidence: 'providers',
    timeoutMs: 300000,
    description: 'truthful Fastly JavaScript CLI execution and deployment candidate'
  }),

  'package-root-native': nodeTask('test/compiled/assert-package-root-native.cjs', {
    evidence: 'native',
    timeoutMs: 240000,
    description: 'package-root Assets and keyed parallel native output'
  }),
  'canonical-native-wasm': nodeTask('test/compiled/assert-canonical-native-wasm.cjs', {
    evidence: 'native',
    timeoutMs: 180000,
    description: 'provider-neutral native compilation and host execution'
  }),
  'fastly-native-http-shell': nodeTask('test/provider/assert-fastly-native-http-shell.cjs', {
    evidence: 'providers',
    timeoutMs: 180000,
    description: 'direct Fastly HTTP request and response shell'
  }),
  'fastly-native-http-effects': nodeTask('test/provider/assert-fastly-native-http-effects.cjs', {
    evidence: 'providers',
    timeoutMs: 300000,
    description: 'Fastly outbound HTTP effects and continuations'
  }),
  'fastly-conditional-kv': nodeTask('test/provider/assert-fastly-conditional-kv.cjs', {
    evidence: 'conformance', timeoutMs: 180000,
    description: 'K3 actual Fastly Native conditional KV ABI, shared bytes, races, deadlines and uncertainty'
  }),
  'fastly-request-headers': nodeTask('test/provider/assert-fastly-request-headers.cjs', {
    evidence: 'providers', timeoutMs: 180000,
    description: 'Fastly Native bounded request-header snapshots, duplicates and fail-closed enumeration'
  }),
  'fastly-numeric-regions': nodeTask('test/provider/assert-fastly-numeric-regions.cjs', {
    evidence: 'native', timeoutMs: 180000, scheduling: { compiler: true },
    description: 'MEM9-02 numeric-region proof, scalar aliases, IEEE values, control and effect parity'
  }),
  'fastly-numeric-budgets': nodeTask('test/provider/assert-fastly-numeric-budgets.cjs', {
    evidence: 'native', timeoutMs: 180000, scheduling: { compiler: true },
    description: 'MEM9-07 read-loop numeric regions, exact cumulative charges, cache parity and terminal exhaustion'
  }),
  'fastly-handle-ownership': nodeTask('test/provider/assert-fastly-handle-ownership.cjs', {
    evidence: 'native', timeoutMs: 300000, scheduling: { compiler: true },
    description: 'MEM9-09 safe-point ownership, alias/cycle lifetime, sparse storage bounds and excluded runtime policies'
  }),
  'fastly-handle-frames': nodeTask('test/provider/assert-fastly-handle-frames.cjs', {
    evidence: 'native', timeoutMs: 300000, scheduling: { compiler: true },
    description: 'MEM9-09B helper/stage roots, effect transfer, Router recovery and pinned resource lifetime'
  }),
  'fastly-native-platform-capabilities': nodeTask('test/provider/assert-fastly-native-platform-capabilities.cjs', {
    evidence: 'providers',
    // Capability/accounting and transport corpora share this task's deadline.
    // Keep a finite budget with headroom for parallel release compilation.
    timeoutMs: 600000,
    description: 'Fastly Config, Secret, KV, and GRIP capabilities'
  }),

  'docs-executable-contracts': nodeTask('test/docs/assert-executable-documentation.cjs', {
    evidence: 'cli',
    timeoutMs: 240000,
    args: ['--section', 'contracts'],
    description: 'source-bound documentation contracts'
  }),
  'docs-executable-init-dev': nodeTask('test/docs/assert-executable-documentation.cjs', {
    evidence: 'cli',
    timeoutMs: 180000,
    args: ['--section', 'init-dev'],
    description: 'documented init and development lifecycle'
  }),
  'docs-migration-schema-lowering': nodeTask('test/docs/assert-migration-schema-lowering-docs.cjs', {
    evidence: 'cli',
    description: 'Express migration, schema/body ownership, and package-lowering documentation contracts'
  }),
  ...Object.fromEntries([
    ['01-hello-json', 180000],
    ['03-fetch-composition/dynamic-probes', 240000],
    ['02-request-schema', 240000],
    ['03-fetch-composition', 180000],
    ['05-fastly-capabilities', 360000],
    ['07-opaque-proxy', 360000],
    ['09-router-lowering', 240000],
    ['10-entities-tools', 240000],
    ['11-events', 300000],
    ['12-pulse-context-mcp', 240000],
    ['13-jwt-es256', 300000]
  ].map(([name, timeoutMs]) => [
    `docs-example-${name.replaceAll('/', '-')}`,
    nodeTask('test/docs/assert-executable-documentation.cjs', {
      evidence: 'cli',
      timeoutMs,
      args: ['--example', name],
      description: `documented ${name} workflow`
    })
  ])),

  'release-packages': nodeTask('test/release/assert-release-packages.cjs', {
    evidence: 'release',
    timeoutMs: 240000,
    description: 'publishable package manifests and tarballs'
  }),
  'release-artifact-determinism': nodeTask('test/release/assert-artifact-determinism.cjs', {
    scheduling: { compiler: false }, // Independent package builds use existing compiled outputs.
    evidence: 'release',
    timeoutMs: 600000,
    description: 'byte-identical package artifacts'
  }),
  'mcp-package': nodeTask('test/mcp/assert-mcp-package.cjs', {
    evidence: 'external', timeoutMs: 180000,
    description: 'PMCP-01 packed CJS/ESM imports, strict declarations, legal layout and pinned official client'
  }),
  'mcp-codex': nodeTask('test/mcp/assert-mcp-codex.cjs', {
    evidence: 'external', timeoutMs: 240000,
    description: 'PMCP-01A locked Codex host against packed adapter with scoped discovery and one governed HTTP call'
  }),
  'mcp-claude': nodeTask('test/mcp/assert-mcp-claude.cjs', {
    evidence: 'external', timeoutMs: 240000,
    description: 'PMCP-01B locked Claude Code host against packed modern adapter with scoped tools and fresh authorization'
  }),
  'mcp-installed': nodeTask('test/mcp/assert-mcp-installed.cjs', {
    evidence: 'external', timeoutMs: 600000, isolatedArtifacts: true,
    description: '07A/07B exact packed source-free MCP and generic resource closures, production host, official client and pinned Codex onboarding; one release-owned gate'
  }),
  'mcp-fastly-local-installed': nodeTask('test/mcp/assert-mcp-installed.cjs', {
    args: ['--fastly-local'], evidence: 'external', timeoutMs: 600000, isolatedArtifacts: true,
    description: '10A exact installed Native context, growth, deadlines and resource lifetime through actual Fastly CLI/Viceroy; local only'
  }),
  'mcp-fastly-clients-installed': nodeTask('test/mcp/assert-mcp-installed.cjs', {
    args: ['--fastly-clients'], evidence: 'external', timeoutMs: 600000, isolatedArtifacts: true,
    description: '10B exact installed Native Viceroy endpoint with pinned SDK both profiles, Claude 2026-07-28 and Codex 2025-06-18; individual terminal receipts'
  }),
  'mcp-wire-proof': nodeTask('test/mcp/assert-mcp-wire-proof.cjs', {
    evidence: 'external', timeoutMs: 300000,
    description: 'MCP-01 pinned official SDK wire proof through the governed Entities HTTP boundary'
  }),
  'callable-public-contract': nodeTask('test/callables/assert-callable-public.cjs', {
    evidence: 'native', timeoutMs: 300000,
    description: 'packed public computation types, checked example, diagnostics and stale callable rejection'
  }),
  'callable-composition-proof': nodeTask('test/callables/assert-callable-proof.cjs', {
    evidence: 'native', timeoutMs: 300000, description: 'Internal shared callable body, route/MCP composition, reachability and bounded rejection proof'
  }),
  'callable-authored-composition': nodeTask('test/callables/assert-callable-composition.cjs', {
    evidence: 'native', timeoutMs: 180000,
    description: '05C authored helper/import composition, multiple callable owners and independent ownership rejection'
  }),
  'callable-authored-javascript': nodeTask('test/callables/assert-callable-javascript.cjs', {
    evidence: 'native', timeoutMs: 180000,
    description: '05D static Node JavaScript calls, packaged source, Native parity and request-owned boundary rejection'
  }),
  'callable-lifetime': nodeTask('test/callables/assert-callable-lifetime.cjs', {
    evidence: 'native', timeoutMs: 300000,
    description: '05F callable failure, fresh-request recovery, cumulative deadlines and allocation evidence'
  }),
  'callable-authored-routed': nodeTask('test/callables/assert-callable-routed.cjs', {
    evidence: 'native', timeoutMs: 300000,
    description: '05E reachable Router and managed MCP calls, shared computation parity and unused emission'
  }),
  'callable-authored-native': nodeTask('test/callables/assert-callable-authored.cjs', {
    evidence: 'native', timeoutMs: 180000,
    description: '05B authored plain Native call, full caller validation, HTTP parity and unused-import elimination'
  }),
  'mcp-native-binding': nodeTask('test/mcp/assert-mcp-native-binding.cjs', {
    evidence: 'native', timeoutMs: 240000,
    description: 'B10-MCP-04 static binding and Node JavaScript/Native/Fastly Native protocol parity with direct Entities dispatch'
  }),
  'mcp-http': nodeTask('test/mcp/assert-mcp-http.cjs', {
    evidence: 'unit', timeoutMs: 30000,
    description: 'MCP-02 bounded protocol admission, discovery, errors, deadlines and Node HTTP bridge'
  }),
  'pulse-context-quality-actual': nodeTask('test/mcp/assert-context-quality.cjs', {
    args: ['actual'], evidence: 'native', timeoutMs: 240000, isolatedArtifacts: true,
    description: '06B actual retrieval evidence; receipt acceptance is separate from completed measurement'
  }),
  'pulse-context-quality-growth': nodeTask('test/mcp/assert-context-quality.cjs', {
    args: ['growth'], evidence: 'native', timeoutMs: 240000, isolatedArtifacts: true,
    description: '06B growth retrieval evidence; receipt acceptance is separate from completed measurement'
  }),
  'pulse-context-quality-repeat': nodeTask('test/mcp/assert-context-quality.cjs', {
    args: ['repeat'], evidence: 'native', timeoutMs: 240000, isolatedArtifacts: true,
    description: '06B repeat retrieval evidence; receipt acceptance is separate from completed measurement'
  }),
  'pulse-context-tools': nodeTask('test/mcp/assert-context-tools.cjs', {
    evidence: 'native', timeoutMs: 300000, description: '06A five-tool MCP parity, independent lexical oracle, Unicode pagination and response bounds'
  }),
  'pulse-context-build': nodeTask('test/mcp/assert-context-build.cjs', {
    evidence: 'unit', timeoutMs: 120000, description: 'B10-MCP-03 independent deterministic resource rebuild, strict formats and non-mutating freshness rejection'
  }),
  'pulse-context-corpus': nodeTask('test/mcp/assert-context-corpus.cjs', {
    evidence: 'unit', timeoutMs: 30000,
    description: 'PMCP-02 immutable bounded context snapshot, deterministic generation, source identity and version mismatch'
  }),
  'pulse-context-application': nodeTask('test/mcp/assert-context-application.cjs', {
    evidence: 'unit', timeoutMs: 30000,
    description: 'PMCP-03 five read-only Entities context operations, real Node JavaScript build, schemas/catalog and bounded MCP projection'
  }),
  'pulse-context-host': nodeTask('test/mcp/assert-context-host.cjs', {
    evidence: 'unit', timeoutMs: 30000,
    description: 'PMCP-04 built-only loopback host, build/corpus identity, bounded MCP readiness, interruption and shutdown'
  }),
  'mcp-tools': nodeTask('test/mcp/assert-mcp-tools.cjs', {
    evidence: 'unit', timeoutMs: 30000,
    description: 'MCP-03 catalog/schema projection, governed HTTP invocation and bounded tool failures'
  }),
  'mcp-compatibility': nodeTask('test/mcp/assert-mcp-compatibility.cjs', {
    evidence: 'unit', timeoutMs: 30000,
    description: 'PMCP-01A opt-in 2025-06-18 framing, modern isolation and shared bounded/authenticated tools'
  }),
  'mcp-authorization': nodeTask('test/mcp/assert-mcp-authorization.cjs', {
    evidence: 'unit', timeoutMs: 30000,
    description: 'MCP-04 resource metadata, token introspection, scoped admission and credential isolation'
  }),
  'mcp-authorization-sdk': nodeTask('test/mcp/assert-mcp-http-sdk.cjs', {
    args: ['--authorization'], evidence: 'external', timeoutMs: 180000,
    description: 'MCP-04 independent OAuth client with controlled issuer, PKCE and protected backend'
  }),
  'mcp-tools-sdk': nodeTask('test/mcp/assert-mcp-wire-proof.cjs', {
    args: ['--adapter'], evidence: 'external', timeoutMs: 300000,
    description: 'MCP-03 independent client against the actual adapter and ordinary Pulse HTTP backend'
  }),
  'mcp-http-sdk': nodeTask('test/mcp/assert-mcp-http-sdk.cjs', {
    evidence: 'external', timeoutMs: 180000,
    description: 'MCP-02 real pinned official client against the private first-party HTTP adapter'
  }),
  'npm-source-installed-workflow': nodeTask('test/cli/assert-npm-source-installed-workflow.cjs', {
    evidence: 'release', timeoutMs: 600000,
    description: 'IMP9-02 independent npm pin/update, imported handlers/helpers and trusted effects on Node/Fastly Native'
  }),
  'cli-entities-installed-workflow': nodeTask('test/cli/assert-cli-entities-installed-workflow.cjs', {
    evidence: 'release', timeoutMs: 600000,
    description: 'example 10 exact packed install and four-mode doctor/inspect/test/dev/build/artifact acceptance'
  }),
  'clean-machine-acceptance': nodeTask('test/release/assert-clean-machine-acceptance.cjs', {
    evidence: 'release',
    timeoutMs: 900000,
    description: 'packed clean-consumer workflows'
  }),
  'release-evidence-authority': nodeTask('test/release/assert-release-evidence-authority.cjs', {
    evidence: 'release',
    timeoutMs: 30000,
    description: 'sixteen-shard aggregation and exact evidence boundary'
  }),
  'deployment-candidates': nodeTask('../scripts/offline-release-candidates.cjs', {
    evidence: 'release',
    timeoutMs: 600000,
    args: ['--replace'],
    description: 'deterministic offline Fastly Native and JavaScript deployment candidates'
  }),
  'guest-link-scalar-control': nodeTask('test/guest-link/assert-scalar-link-control.cjs', {
    evidence: 'external',
    timeoutMs: 120000,
    isolatedArtifacts: true,
    description: 'independently compiled Rust-to-AssemblyScript scalar link control'
  }),
  'guest-link-memory-matrix': nodeTask('test/guest-link/assert-memory-matrix.cjs', {
    evidence: 'external',
    timeoutMs: 180000,
    isolatedArtifacts: true,
    description: 'negative and single-owner Rust-to-AssemblyScript memory matrix'
  }),
  'guest-link-final-reality': nodeTask('test/guest-link/assert-final-artifact-reality.cjs', {
    evidence: 'external',
    timeoutMs: 360000,
    isolatedArtifacts: true,
    description: 'optimized guest-link audit and Node/Fastly target reality'
  }),
  'guest-link-feasibility-decision': nodeTask('test/guest-link/assert-phase-a-decision.cjs', {
    evidence: 'external',
    timeoutMs: 720000,
    isolatedArtifacts: true,
    description: 'evidence-bound guest-link Phase A decision and stop gate'
  }),
  'guest-link-contract-design': nodeTask('test/guest-link/assert-contract-design.cjs', {
    evidence: 'external',
    timeoutMs: 30000,
    isolatedArtifacts: true,
    description: 'repository-bound guest-unit contracts, ownership, and pipeline design'
  }),
  'fastly-dynamic-backends-installed': nodeTask('test/provider/assert-fastly-dynamic-backends-installed.cjs', {
    evidence: 'external', timeoutMs: 600000, scheduling: { compiler: true },
    description: 'R08 exact installed Native/JavaScript multi-origin parity, lifecycle, local Compute and 1/4/16/32 overhead'
  }),
  'fastly-stdio-installed': nodeTask('test/provider/assert-fastly-stdio-installed.cjs', {
    evidence: 'external', timeoutMs: 600000,
    description: 'exact installed Native stdout, strict ABI failures and real Viceroy delivery'
  }),
  'provider-fastly-compute-reality': nodeTask('test/provider/assert-fastly-compute-reality.cjs', {
    evidence: 'external',
    timeoutMs: 300000,
    description: 'real Fastly Compute local execution'
  }),
  'release-tag': nodeTask('test/release/assert-release-tag.cjs', {
    evidence: 'unit',
    description: 'release-owner tagging guards and immutable tag identity'
  }),
  'release-feature-acceptance': nodeTask('test/release/assert-release-feature-acceptance.cjs', {
    evidence: 'unit',
    description: 'installed feature gate coverage and exact candidate report rejection'
  }),
  's3-upload-installed': nodeTask('test/s3/put-body/installed.cjs', {
    evidence: 'external', scheduling: { compiler: true }, timeoutMs: 600000,
    description: 'Exact installed S3 uploads across both Node launchers and local Viceroy; requires PULSE_VICEROY_BIN'
  }),
  's3-body-installed': nodeTask('test/s3/s3-body-installed.cjs', { scheduling: { compiler: true },
    timeoutMs: 300000, description: 'installed S3 binary bodies on Node Native/JavaScript and Fastly Native ABI fixtures'
  }),
  'release-seal-lifecycle': nodeTask('test/release/assert-release-seal-lifecycle.cjs', {
    evidence: 'unit', timeoutMs: 60000,
    description: 'durable seal heartbeat, terminal receipts and bounded process/cleanup lifecycle'
  }),
  'release-checkpoints': nodeTask('test/release/assert-release-checkpoints.cjs', {
    description: 'Same-candidate receipt integrity, output retention and dependency invalidation'
  }),
  'release-recovery-runner': nodeTask('test/release/assert-release-recovery-runner.cjs', {
    timeoutMs: 90000,
    description: 'Real subprocess late-failure recovery and fail-closed reruns'
  }),
  'release-recovery': nodeTask('test/release/assert-release-recovery.cjs', {
    description: 'Recovery input identity, checkout exclusion and retained-attempt expiry'
  }),
  'release-runtime-policy': nodeTask('test/release/assert-release-runtime-policy.cjs', {
    evidence: 'unit',
    description: 'Node release-line acceptance and Fastly CLI lifecycle ownership'
  }),
  'cli-javascript-target-compilation': nodeTask('test/cli/assert-cli-javascript-target-compilation.cjs', {
    evidence: 'javascript',
    timeoutMs: 120000,
    description: 'explicit JavaScript target propagation, ordinary imports, source execution and Native rejection'
  })
});

// Full development tasks stay directly selectable and in their functional
// profiles. In release, these exact corpora run through installed exports inside
// clean-machine acceptance. Workspace-only source-index assertions stay in unit.
const installedCorpusOwners = Object.freeze({
  's3-native-read': 's3',
  's3-write-conformance': 's3',
  's3-list-delete-conformance': 's3',
  's3-transfer-conformance': 's3',
  'request-budget-transport': 'request-deadline',
  'multifile-source-identity': 'multifile',
  'http-input-outcomes': 'http-input',
  'kv-conditional-adversarial': 'kv'
});

const profiles = Object.freeze({
  unit: Object.freeze([
    'memory-attribution-analysis',
    'stab04-evidence-contract',
    'binary-resource-admission',
    'report-capsule-contract',
    'cli-report-workflow',
    'cli-compare-workflow',
    'fastly-forwarding-evidence',
    'cli-report-viewer',
    'cli-report-retained-evidence',
    'cli-report-host-extensions',
    'cli-report-size-evidence',
    'cli-report-capture-proof',
    'cli-report-entry-proof',
    'cli-report-reference-provenance',
    'cli-report-handler-topology',
    'cli-report-handler-associations',
    'cli-report-relationships',
    'cli-report-imported-inputs',
    'cli-report-resource-inventory',
    'cli-report-graph-diagnostics',
    'multifile-source-indexes',
    'guest-json-roundtrip',
    'pure-helper-contract',
    'callable-source-admission',
    'suite-shape',
    'test-orchestration',
    'package-exports',
    'boundaries',
    'workspace-hygiene',
    'hidden-contracts',
    'release-feature-acceptance',
    'release-runtime-policy',
    'release-seal-lifecycle',
    'release-checkpoints',
    'release-recovery-runner',
    'release-recovery',
    'release-tag',
    'api-surface',
    'logging-contract',
    's3-design-contract',
    'kv-design-contract',
    'kv-conditional-runtime',
    'kv-conditional-gates',
    's3-read-contract',
    's3-write-contract',
    's3-list-delete-contract',
    'crypto-config-planning',
    'crypto-es256-signing',
    'crypto-rs256',
    'crypto-digest-text-contract',
    'crypto-mac-text-corpus',
    'crypto-mac-text-contract',
    'crypto-mac-text-provider',
    'crypto-mac-text-proof-contract',
    'reachable-graph',
    'project-modules',
    'package-reachability',
    'external-lowerers',
    'package-runtime',
    'provider-toolchain',
    'lifecycle-contract',
    'resource-admission',
    'schema-registry',
    'continuation-registry',
    'entities-contracts',
    'entities-schema-bridge',
    'entities-javascript-runtime',
    'entities-json-rpc-corpus',
    'mcp-http',
    'pulse-context-corpus',
    'pulse-context-build',
    'pulse-context-application',
    'pulse-context-host',
    'mcp-compatibility',
    'mcp-tools',
    'mcp-authorization',
    'entities-package-owned-lowering',
    'entities-catalog',
    'entities-inspection',
    'entities-orchestration-demo'
  ]),
  native: Object.freeze([
    'node-native-setup-smoke',
    'node-saturation-smoke',
    'context-native-proof',
    'npm-source-imports',
    'fastly-numeric-regions',
    'fastly-numeric-budgets',
    'fastly-handle-ownership',
    'fastly-handle-frames',
    'pure-helper-vocabulary',
    'pure-string-index',
    'pure-field-projection',
    'pure-guarded-arguments',
    'pure-source-helpers',
    'pure-record-helpers',
    'pure-argument-helpers',
    'pure-loop-helpers',
    'fastly-driver-behavior-o09',
    'kv-native-abi-feasibility',
    's3-native-read',
    's3-body-read',
    's3-public-upload',
    's3-node-transport',
    'canonical-api-lowering',
    'canonical-native-plan',
    'shared-stage-o19',
    'str02b-node-native',
    'native-lifecycle',
    'lifecycle-foundation',
    'fastly-lifecycle',
    'fastly-router-terminal',
    'terminal-qualification-contract',
    'resource-ownership-cost',
    'resource-ledger',
    'fastly-forwarding-accounting',
    'fastly-fetch-cohorts',
    'fastly-incoming-body-forwarding',
    'str03a-generated-output',
    'str03c-bounded-transforms',
    'bounded-app-logic',
    'bounded-read-loops',
    'bounded-loop-helpers',
    'logging-lowering',
    'canonical-router-lowering',
    'canonical-router-terminal-middleware',
    'router-selected-groups',
    'json-as-compatibility',
    'entities-envelope-feasibility',
    'entities-managed-handler',
    'entities-managed-handler-effects',
    'entities-native-runtime',
    'entities-hardening',
    'entities-node-native-workflow',
    'pulse-context-tools',
    'pulse-context-quality-actual',
    'pulse-context-quality-growth',
    'pulse-context-quality-repeat',
    'callable-public-contract',
    'callable-composition-proof',
    'callable-authored-native',
    'callable-authored-composition',
    'callable-authored-javascript',
    'callable-authored-routed',
    'callable-lifetime',
    'mcp-native-binding',
    'fastly-entities-native-workflow',
    'crypto-native-guest-source',
    'guest-link-package',
    'guest-link-materialization-stage',
    'guest-link-audit-diagnostics',
    'assets-lowering-plan',
    'assets-package-owned-lowering',
    'assets-native-embedded',
    'grip-package-owned-lowering',
    'jwt-package-owned-lowering',
    'canonical-api-runtime',
    'canonical-opaque-node-emission',
    'grip-package-runtime',
    'grip-terminal',
    'package-root-native',
    'canonical-native-wasm'
  ]),
  javascript: Object.freeze([
    'cli-javascript-target-compilation',
    'target-support',
    'jwt-javascript-admission',
    'crypto-runtime-builtin',
    'javascript-effect-adapter',
    'logging-runtime',
    'assets-javascript-runtime'
  ]),
  conformance: Object.freeze([
    'native-context-primitives',
    'binary-resource-execution',
    'effect-collections',
    'effect-collection-providers',
    'jwt-signing',
    'jwt-es256-signing',
    'jwt-rs256',
    'jwt-explicit-token',
    'jwt-status-token',
    'jwt-fetched-jwks',
    'jwt-linked-schemas',
    'jwt02-native-composition',
    'jwt02-runtime-boundaries',
    's3-write-conformance',
    's3-list-delete-conformance',
    's3-transfer-conformance',
    'crypto-cross-target-conformance',
    'crypto-request-signing',
    'crypto-mac-text-conformance',
    'crypto-digest-text-conformance',
    'crypto-digest-storage-conformance',
    'multifile-source-identity',
    'text-capacity-conformance',
    'events-conformance',
    'events-results',
    'node-router-context-parity',
    'catalog-router-parity',
    'fetch-projections-request-bodies',
    'config-secrets-kv-redaction',
    'kv-conditional-conformance',
    'kv-conditional-adversarial',
    'fastly-conditional-kv',
    'schema-codecs',
    'schema-kv-parity',
    'time-conformance',
    'time-consumer',
    'request-budget-transport',
    'node-launcher',
    'http-input-outcomes',
    'application-errors',
    'application-error-boundaries',
    'node-cross-target-conformance',
    'grip-cross-target-conformance',
    'four-mode-conformance'
  ]),
  cli: Object.freeze([
    'report-capsule-contract',
    'cli-report-workflow',
    'cli-compare-workflow',
    'cli-report-viewer',
    'cli-report-retained-evidence',
    'cli-report-host-extensions',
    'cli-report-size-evidence',
    'cli-report-capture-proof',
    'cli-report-entry-proof',
    'cli-report-reference-provenance',
    'cli-report-handler-topology',
    'cli-report-handler-associations',
    'cli-report-relationships',
    'cli-report-imported-inputs',
    'cli-report-resource-inventory',
    'cli-report-graph-diagnostics',
    'cli-command-spec',
    'cli-init-workflow',
    'cli-project-workflow',
    'cli-harness-workflow',
    'cli-expansion-doctor',
    'cli-project-guards',
    'cli-dev-workflow',
    'cli-fixture-state-workflow',
    'cli-schema-json-workflow',
    'entities-node-native-workflow',
    'mcp-native-binding',
    'fastly-entities-native-workflow',
    'events-cli-workflow',
    'cli-diagnostics',
    'cli-stab05-compiler-replay',
    'docs-executable-contracts',
    'docs-executable-init-dev',
    'docs-migration-schema-lowering',
    'docs-example-01-hello-json',
    'docs-example-03-fetch-composition-dynamic-probes',
    'docs-example-02-request-schema',
    'docs-example-03-fetch-composition',
    'docs-example-05-fastly-capabilities',
    'docs-example-07-opaque-proxy',
    'docs-example-09-router-lowering',
    'docs-example-10-entities-tools',
    'docs-example-11-events',
    'docs-example-12-pulse-context-mcp',
    'docs-example-13-jwt-es256'
  ]),
  providers: Object.freeze([
    'provider-packages',
    'provider-fastly-package',
    'provider-fastly-apps',
    'canonical-grip-fastly',
    'fastly-cli-gate-surface',
    'fastly-javascript-packaging',
    'fastly-javascript-runtime',
    'fastly-javascript-tooling',
    'fastly-native-http-shell',
    'fastly-native-http-effects',
    'fastly-native-platform-capabilities',
    'fastly-request-headers'
  ]),
  release: Object.freeze([
    'crypto-mac-text-installed',
    '@unit',
    '@native',
    '@javascript',
    '@conformance',
    '@cli',
    '@providers',
    'lifecycle-contract-installed',
    'lifecycle-foundation-installed',
    'release-packages',
    'release-artifact-determinism',
    'clean-machine-acceptance',
    'cli-entities-installed-workflow',
    'npm-source-installed-workflow',
    'release-evidence-authority',
    'deployment-candidates'
  ])
});

function expandProfile(name, stack = []) {
  const entries = profiles[name];
  if (!entries) throw new Error(`Unknown PulseWasm test profile: ${name}`);
  if (stack.includes(name)) throw new Error(`Circular PulseWasm test profile: ${[...stack, name].join(' -> ')}`);
  const expanded = [];
  for (const entry of entries) {
    if (entry.startsWith('@')) expanded.push(...expandProfile(entry.slice(1), [...stack, name]));
    else expanded.push(entry);
  }
  return [...new Set(expanded)].filter(task => name !== 'release' || !Object.hasOwn(installedCorpusOwners, task));
}

module.exports = { wasmRoot, tasks, profiles, expandProfile, installedCorpusOwners };
