'use strict';

const assert = require('node:assert/strict');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const contract = require('../../packages/contracts/src/provider/host-extension');
const fixture = require('../support/cache-text-fixture.cjs')();
const terminal = require('../support/host-extension-fixture.cjs')();
const read = `const key = 'px:' + ctx.req.path;
  const found = await lookup(ctx, key);
  if (found.status === 'hit') return ctx.text(found.text);`;
const load = read + `
  const text = await ctx.fetch('https://origin.test/data').text();
  if (found.status === 'miss') {
    const filled = await fill(ctx, key, found.claim, text, 2);
    if (filled.status === 'filled') return ctx.text(text);
  }
  return ctx.text(text);`;
const reject = (code, fn) => assert.throws(fn, {code:'PULSE_HOST_EXTENSION_' + code});

try {
  require('./assert-fastly-returning-package.cjs')(fixture);
  assert.deepEqual(adapter.ADMISSION.services, ['returning.v1', 'terminal-request-backend.v1']);
  for (const routed of [false, true]) {
    const { plan, options } = fixture.compile(load, routed);
    const selected = adapter.select(plan, options);
    assert.deepEqual(selected.map(row => row.effect.operation), ['lookup', 'fill']);
    assert.deepEqual(selected.map(row => row.index), [0, 2]);
    assert.deepEqual(adapter.hooks(selected), []);
    const policy = adapter.policy(selected, []);
    assert.equal(policy.imports.length, 6);
    assert.equal(policy.contributions.length, 2);
    assert(!policy.contributions.some(c => c.operation === 'cancel'));
    // Admission must not feed this plan through the terminal source generator.
    reject('TARGET', () => platform.generateFastlyNativePlatformCapabilitiesAssemblyScript(plan, {
      ...options, bindings:{backends:{'https://origin.test':'origin'}}
    }));
    const wrong = edit => {
      const copy = structuredClone(plan);
      edit(copy, copy.effects[0], copy.effects[2]);
      reject('PLACEMENT', () => adapter.select(copy,options));
    };
    for (const edit of [
      (p,e) => e.grouped=true, (p,e) => e.result.mode='return',
      (p,e) => e.declaredResult='host-terminal', (p,e) => e.result.valueKind='string',
      (p,e) => e.result.localId='missing', (p,e) => e.resource.value='another',
      (p,e) => e.inputs[0].value.entries[1].value.value='another',
      (p,e) => e.inputs[1].value.entries.push({}), (p,e) => e.inputs[2].value.entries[0].key.value='wrong',
      (p,e,f) => f.inputs[2].value.entries[3].value.valueKind='string',
      (p,e,f) => f.inputs[2].value.entries[1].value.object.id='borrowed',
      (p,e) => e.continuationId='missing', p => p.continuations[0].effectIds.push('other'),
      (p,e) => e.statementPath='entry.body[99]', (p,e) => e.routerEntryStableId='foreign',
      p => p.packages.application={}, p => p.packages.effects[0].result='host-terminal',
      p => p.packages.effects[0].operation='fill'
    ]) wrong(edit);
    for (const maxDurationMs of [undefined,0,1.1,30001])
      reject('BINDING', () => adapter.select(plan,{...options,maxDurationMs}));
    reject('TARGET', () => adapter.select(plan,{...options,targetDescriptor:{...adapter.TARGET,target:'javascript'}}));
    reject('TARGET', () => adapter.select(plan,{...options,targetDescriptor:{...adapter.TARGET,provider:'node'}}));
    reject('CONFLICT', () => adapter.select(plan,{...options,realizationArtifacts:[
      ...options.realizationArtifacts,{...fixture.artifacts[0],id:fixture.name+':other'}]}));
  }

  const cancel = fixture.compile(read + `
    if (found.status === 'miss') {
      const released = await cancel(ctx, key, found.claim);
      return ctx.text(released.status);
    }
    return ctx.text('bypass');`);
  const policy = adapter.policy(adapter.select(cancel.plan, cancel.options), []);
  assert.equal(policy.imports.length, 5);
  assert(!policy.imports.some(i => i.name === 'transaction_insert'));

  const repeated = fixture.compile(`if (ctx.req.path === '/a') {
    const first = await lookup(ctx, 'a'); return ctx.text(first.status);
  }
  const second = await lookup(ctx, 'b'); return ctx.text(second.status);`);
  const sites = adapter.select(repeated.plan, repeated.options);
  assert.equal(sites.length, 2);
  assert.equal(adapter.policy(sites, []).contributions.length, 1);

  const handoff = terminal.compile();
  for (const effects of [[...handoff.plan.effects,...repeated.plan.effects],
    [...repeated.plan.effects,...handoff.plan.effects]]) {
    reject('CONFLICT', () => adapter.select({...repeated.plan,effects},{
      ...repeated.options,realizationArtifacts:[...fixture.artifacts,terminal.artifact]
    }));
  }

  const plain = fixture.compile("return ctx.text('plain');");
  const emit = realizationArtifacts => platform.compileFastlyNativePlatformCapabilitiesPlan(plain.plan,
    { ...plain.options, requirePlatformCapability:false, realizationArtifacts });
  const absent = emit([]), unused = emit(fixture.artifacts);
  assert.deepEqual(unused.wasm, absent.wasm);
  assert.deepEqual(unused.inspection.imports, absent.inspection.imports);
  assert(!WebAssembly.Module.imports(new WebAssembly.Module(unused.wasm)).some(i => i.module === 'fastly_cache'));
  assert.equal(unused.manifest.hostExtensions, undefined);
  assert.equal(contract.RETURNING_SERVICE,'returning.v1');
  console.log('ok - CACHE-01 Fastly local binding, Router placement, terminal isolation and unused bytes');
} finally {
  fixture.close();
  terminal.close();
}
