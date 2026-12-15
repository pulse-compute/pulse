'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const contract = require('../../packages/contracts/src/provider/host-extension');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const { assertExactProviderNative } = require('../../../packages/provider-fastly/src/build/canonical-target');
const { sensor, definitions, wait, runtime, imports, baseline, wasm } = require('../support/returning-sensor.cjs');
const reject = (code, fn) => assert.throws(fn, { code: 'PULSE_HOST_EXTENSION_' + code });
const { binding, grant } = contract.returning;
const bind = (overrides, source = runtime.observe) =>
  binding({ ...definitions.observe, ...overrides }, '__fixture_observe', source);

for (const key of ['capMs', 'reserveMs']) {
  for (const value of [-1, 1.5, 30001, Infinity, NaN, null, undefined, '100', true]) {
    reject('INVALID', () => bind({ wait: { ...wait, [key]: value } }));
  }
  const omitted = { ...wait };
  delete omitted[key];
  reject('INVALID', () => bind({ wait: omitted }));
  for (const value of [0, 30000]) assert.equal(bind({ wait: { ...wait, [key]: value } }).definition.wait[key], value);
}
for (const value of [null, [], false, undefined, { ...wait, handle: 7 },
  { ...wait, get capMs() { throw Error('accessor evaluated'); } }]) reject('INVALID', () => bind({ wait: value }));
reject('PROTOCOL', () => bind({ wait: { ...wait, version: 'bounded-wait.v2' } }));
reject('SOURCE', () => binding(definitions.observe, '__fixture_observe'));
reject('SOURCE', () => bind({ runtimeSha256: '0'.repeat(64) }));
for (const stolen of [...imports.slice(0, 2), { ...imports[0], name: 'is_ready' }])
  reject('CONFLICT', () => bind({ imports: [stolen] }));

const fx = sensor();
try {
  const body = 'const value = await read(ctx, 7); return ctx.text(value.status);';
  const { plan, options } = fx.compile(body, false, 'observe as read, sample');
  const selected = adapter.select(plan, options);
  assert.equal(selected.length, 1);
  const [artifact] = options.realizationArtifacts;
  const policy = adapter.policy(selected, baseline);
  assert.equal(policy.contributions.length, 1);
  assert.deepEqual(policy.contributions[0].definition.wait, wait);
  assert.deepEqual(policy.imports.map(i => i.name), ['acquire', 'begin', 'release']);
  assert(Object.isFrozen(policy.contributions[0].definition.wait));
  const returningSha256 = grant(policy.contributions);
  assert.equal(returningSha256, '573ecd6afa376762ec6d6a54fbad2496221d150483c28fade88079aad8d8cff0');
  assert.equal(returningSha256, grant(adapter.policy(selected, []).contributions));
  for (const data of [
    bind({ wait: { ...wait, capMs: 151 } }), bind({ wait: { ...wait, reserveMs: 249 } }),
    bind({}, runtime.observe + '\n'), bind({ imports: [{ ...imports[2], parameters: ['i64'] }, ...imports.slice(3)] }),
    binding(Object.fromEntries(Object.entries(definitions.observe).filter(([k]) => k !== 'wait')), '__fixture_observe', runtime.observe)
  ]) {
    const changed = { ...artifact, data };
    const rows = contract.composeImportPolicy([], [changed]).contributions;
    assert.notEqual(grant(rows), returningSha256);
    assert.notEqual(data.sha256, artifact.data.sha256);
    reject('BINDING', () => adapter.source(adapter.select(plan, { ...options, realizationArtifacts: [changed] }), { returningSha256 }));
  }
  const mutate = edit => {
    const copy = structuredClone(artifact);
    edit(copy.data);
    return () => contract.normalizeContribution(copy);
  };
  reject('SOURCE', mutate(d => delete d.runtime));
  reject('SOURCE', mutate(d => d.runtime += '\n'));
  reject('SOURCE', mutate(d => d.definition.wait.capMs++));
  reject('SIGNATURE', mutate(d => d.imports[0].parameters[0] = 'i64'));
  reject('CONFLICT', () => adapter.policy(selected, [...baseline, { module: 'sensor', name: 'begin', kind: 'function' }]));
  const sibling = fx.artifacts.find(a => a.data.operation === 'sample');
  const hijack = binding({ ...definitions.sample, imports: [imports[0]] }, '__fixture_sample', runtime.sample);
  reject('CONFLICT', () => contract.composeImportPolicy([], [artifact, { ...sibling, data: hijack }]));
  reject('OWNER', () => contract.composeImportPolicy([], [artifact, { ...sibling, contractId: 'other' }]));
  reject('CONFLICT', () => adapter.select(plan, { ...options, realizationArtifacts: [artifact, { ...artifact, id: artifact.id + '-other' }] }));

  const routed = fx.compile(body, true, 'observe as read');
  assert.equal(adapter.select(routed.plan, routed.options)[0].effect.operation, 'observe');
  for (const override of [{ target: 'javascript' }, { provider: 'node' }, { automaticFallback: true }])
    reject('TARGET', () => adapter.select(plan, { ...options, targetDescriptor: { ...adapter.TARGET, ...override } }));
  reject('BINDING', () => adapter.select(plan, { ...options, maxDurationMs: undefined }));
  for (const edit of [e => e.grouped = true, e => e.result.mode = 'return', e => e.continuationId = 'foreign']) {
    const copy = structuredClone(plan);
    edit(copy.effects[0]);
    reject('PLACEMENT', () => adapter.select(copy, options));
  }
  // A reader compiled against the previous interface cannot infer support
  // from newer installed contracts, even with the right project grant.
  for (const reader of [undefined, { returningWait: 'bounded-wait.v2' }]) {
    reject('TARGET', () => contract.select(plan.effects, [artifact], adapter.TARGET, reader));
    reject('TARGET', () => contract.auditWasm(wasm(), policy, reader));
  }
  const audit = rows => contract.auditWasm(wasm(rows), policy, adapter.READER);
  assert(WebAssembly.validate(wasm()));
  assert.equal(audit(imports).observedImports.length, imports.length);
  for (const [i] of imports.entries()) {
    reject('SIGNATURE', () => audit(imports.filter((_, j) => j !== i)));
    reject('SIGNATURE', () => audit(imports.map((row, j) => i === j ? { ...row, results: ['f32'] } : row)));
  }
  reject('IMPORT', () => audit([...imports, { ...imports[2], name: 'extra' }]));
  reject('IMPORT', () => audit([...imports, imports[2]]));
  reject('IMPORT', () => audit([...imports, { ...imports[0], name: 'is_ready' }]));
  const probe = { ...imports[0], name: 'is_ready', parameters: ['i32', 'i32'] };
  const timing = adapter.policy(selected, [...baseline, { ...baseline[0], name: 'is_ready' }]);
  contract.auditWasm(wasm([...imports, probe]), timing, adapter.READER);
  reject('SIGNATURE', () => contract.auditWasm(wasm([...imports, { ...probe, parameters: [] }]), timing, adapter.READER));

  // An import-only binary is still ineligible for execution after grant review.
  const hash = require('node:crypto').createHash('sha256').update(wasm()).digest('hex');
  const native = { version: platform.FASTLY_NATIVE_PLATFORM_CAPABILITIES_VERSION, wasm: wasm(),
    manifest: { wasm: { sha256: hash }, hostExtensions: { finalWasmSha256: hash, importPolicy: policy } } };
  for (const bindings of [{}, { returningSha256: '0'.repeat(64) }]) {
    reject('BINDING', () => platform.generateFastlyNativePlatformCapabilitiesAssemblyScript(plan, { ...options, bindings }));
    reject('BINDING', () => assertExactProviderNative(native, bindings));
  }
  reject('TARGET', () => assertExactProviderNative(native, { returningSha256 }));
  const colliding = binding(definitions.sample, artifact.data.entry + '_skip', runtime.sample);
  reject('CONFLICT', () => contract.composeImportPolicy([], [artifact, { ...sibling, data: colliding }]));

  const file = path.join(fx.root, 'types.ts');
  fs.writeFileSync(file, `import { observe } from '${fx.name}';
    async function test(ctx: object) {
      const result = await observe(ctx, 7);
      if (result.status === 'ready') {
        // @ts-expect-error The pending handle is private to the package.
        result.handle;
        return result.ok;
      }
      // @ts-expect-error A timeout or skip carries no acquired value.
      return result.ok;
    }`);
  const program = ts.createProgram([file], { strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler });
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => d.messageText), []);

  // Reachability alone selects the capability. Even a legacy reader can
  // select and audit the synchronous sibling in the same installation.
  const plain = fx.compile(body, false, 'sample as read, observe');
  const sync = contract.select(plain.plan.effects, fx.artifacts, adapter.TARGET);
  assert.deepEqual(sync.map(a => a.data.operation), ['sample']);
  const bindings = { returningSha256: grant(contract.composeImportPolicy([], sync).contributions) };
  const emit = realizationArtifacts => platform.compileFastlyNativePlatformCapabilitiesPlan(plain.plan,
    { ...plain.options, bindings, realizationArtifacts });
  const absent = emit(sync), unused = emit(fx.artifacts);
  assert.deepEqual(unused.wasm, absent.wasm);
  assert.deepEqual(unused.manifest.hostExtensions, absent.manifest.hostExtensions);
  assert.deepEqual(unused.manifest.hostExtensions.importPolicy.imports, definitions.sample.imports);
  contract.auditWasm(unused.wasm, unused.manifest.hostExtensions.importPolicy);
  console.log('ok - BOUND-01 opt-in, reviewed identity, provider-only readiness ABI, execution gates and unchanged synchronous bytes');
} finally {
  fx.close();
}
