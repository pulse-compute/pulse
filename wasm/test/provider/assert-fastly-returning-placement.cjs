'use strict';
// PULSE-00: characterize the provider boundary using authored Pulse projects.
// Keep the same public lookup/fill handler, request path and fixture grant.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const compiler = require('../../packages/compiler/src/canonical-project-compiler');
const { buildCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan');
const contract = require('../../packages/contracts/src/provider/host-extension');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const { executeFastlyNativePlatformCapabilities: execute } = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host');
const check = require('../support/bounded-cache-host.cjs');

const prefix = '/api/v1/resources';
const requestPath = prefix + '/example';
const direct = `app.get('${prefix}/:id', leaf);`;
const mount = `app.mount('${prefix}', child);`;
const policyUrl = 'https://origin.test/admission';
const guard = `async (ctx, next) => {
  const allowed = await ctx.fetch('${policyUrl}').text();
  if (allowed !== 'yes') return ctx.text('Denied', {status:403});
  return next();
}`;
const error = "app.error(async (error, ctx, next) => ctx.text('Failed', {status:503}));";
const composedKinds = ['mount', 'use', 'mount', 'route', 'error'];
const composed = `app.mount('/', admission); ${mount} ${error}`;

function project(fx, registrations, imports) {
  const file = path.join(fx.root, 'app.ts');
  fs.writeFileSync(file, `import {Pulse} from '@pulse-compute/pulse';
    ${imports.map(name => `import ${name} from './${name}';`).join('\n')}
    const app = new Pulse({auto:true});
    ${registrations}
    export default app;`);
  const compiled = compiler.compileCanonicalProject(file, {
    rootDir: fx.root, workspaceRoot: path.resolve(__dirname, '../../..'),
    strict: true, requireAsync: true, packageDirs: [fx.pkg],
    applicationProjectMetadata: {
      selectedProfile: { name: 'test', source: 'fixture' }, strict: true, target: 'native', host: 'fastly',
      projectHash: '1'.repeat(64), configPlanHash: '2'.repeat(64), bindings: {config: [], secret: []}, fragments: {}
    }
  });
  return { plan: buildCanonicalNativePlan(compiled), options: {
    maxDurationMs: 2000, realizationArtifacts: compiler.packageRealizationArtifactsForCompiled(compiled)
  } };
}

// A structural mount has no private route handler of its own.
function assertLeaf(plan, kinds) {
  const entries = plan.routing.entries;
  assert.deepEqual(entries.map(entry => entry.kind), kinds);
  const route = entries.find(entry => entry.kind === 'route');
  assert.equal(route.path, prefix + '/:id');
  assert.deepEqual(plan.handlers.map(row => row.id), [route.stableId]);
  const [handler] = plan.handlers;
  assert.equal(handler.source.file, 'leaf.ts');
  assert.equal(handler.handlerId, route.handlerId);
  const effects = plan.effects.filter(e => e.kind === 'host.extension');
  assert.deepEqual(effects.map(e => e.operation), ['lookup', 'fill']);
  for (const effect of effects) {
    const local = plan.locals.find(row => row.id === effect.result.localId);
    const continuation = plan.continuations.find(row => row.id === effect.continuationId);
    assert(local && continuation, effect.operation + ' needs a result local and continuation');
    assert.equal(effect.result.mode, 'bind');
    assert.equal(local.scopeId, handler.id);
    assert.equal(local.routerEntryStableId, handler.id);
    assert.equal(local.statementPath, effect.statementPath);
    assert(effect.statementPath.startsWith('handlers.' + handler.id + '.body['));
    assert.equal(continuation.statementPath, effect.statementPath);
    assert.equal(continuation.kind, 'host.extension');
    assert.deepEqual(continuation.effectIds, [effect.id]);
    for (const site of [effect, continuation]) {
      assert.equal(site.routerEntryStableId, handler.id);
      assert.equal(site.applicationEntryStableId, handler.id);
      assert.equal(site.routerEntryKind, 'route');
      assert.equal(site.applicationEntryKind, 'route');
    }
  }
  return route;
}

module.exports = function returningPlacement(fx, compile) {
  const leafFile = path.join(fx.root, 'leaf.ts');
  fs.copyFileSync(path.resolve(__dirname, '../fixtures/returning-cache-bounded/required.ts'), leafFile);
  fs.writeFileSync(path.join(fx.root, 'child.ts'), `import {Router} from '@pulse-compute/runtime';
    import leaf from './leaf';
    const child = new Router(); child.get('/:id', leaf); export default child;`);
  fs.writeFileSync(path.join(fx.root, 'admission.ts'), `import {Router} from '@pulse-compute/runtime';
    const admission = new Router(); admission.use(${guard}); export default admission;`);

  const flat = project(fx, direct, ['leaf']);
  const directRoute = assertLeaf(flat.plan, ['route']);
  const native = compile(flat);
  const selected = adapter.select(flat.plan, flat.options);
  const returningSha256 = contract.returning.grant(adapter.policy(selected, []).contributions);
  const backends = {'https://origin.test': 'origin'};
  check(native, {path: requestPath, leader: 'fill'}, 200, 'Featured',
    'start select acquire state length body read read read read readerClose close');
  check(native, {path: requestPath}, 200, 'Featured', 'start select acquire state insert write publish close');

  // Mount, middleware and error entries each block placement independently.
  // The composed case models admission before a separate mounted reader.
  for (const [source, imports, kinds, eligibility] of [
    [mount, ['child'], ['mount', 'route']],
    [`app.mount('${prefix}', child, {state:'family', equals:'read'});`, ['child'], ['mount', 'route'],
      {state:'family', equals:'read'}],
    [`app.use(${guard}); ${direct}`, ['leaf'], ['use', 'route']],
    [direct + error, ['leaf'], ['route', 'error']],
    [composed, ['admission', 'child'], composedKinds]
  ]) {
    const {plan, options} = project(fx, source, imports);
    const route = assertLeaf(plan, kinds);
    assert.equal(route.handlerId, directRoute.handlerId);
    if (kinds[0] === 'mount') {
      // The same authored function belongs to a different registration.
      assert.notEqual(route.stableId, directRoute.stableId);
      const entry = plan.routing.entries.find(e => e.childRouter === route.router);
      assert(entry, 'the reader must be a child of its mount');
      assert.equal(entry.childStartIndex, route.index);
      assert.equal(entry.parentContinueIndex, route.nextIndex);
      assert.deepEqual(entry.eligibility, eligibility);
    }
    // Supply the same reviewed fixture contribution set so a missing grant
    // or backend cannot be mistaken for the expected placement diagnostic.
    const generate = () => platform.generateFastlyNativePlatformCapabilitiesAssemblyScript(plan,
      {...options, bindings: {backends, returningSha256}});
    assert.throws(generate, err => {
      assert.equal(err.code, 'PULSE_HOST_EXTENSION_PLACEMENT');
      assert.equal(err.detail.sourceBasis, 'authored-entry');
      assert.deepEqual(err.detail.loc, route.nativeBody.source);
      return true;
    });
  }

  // Control: the identical admission and dispatch topology runs without cache.
  fs.writeFileSync(leafFile, "export default async function leaf(ctx) { return ctx.text(ctx.param('id')); }");
  const plain = project(fx, composed, ['admission', 'child']);
  assert.deepEqual(plain.plan.routing.entries.map(entry => entry.kind), composedKinds);
  const control = platform.compileFastlyNativePlatformCapabilitiesPlan(plain.plan,
    {...plain.options, requirePlatformCapability: false, bindings: {backends}});
  assert(!WebAssembly.Module.imports(new WebAssembly.Module(control.wasm)).some(i => i.module === 'fastly_cache'));
  for (const [policy, status, body] of [['no', 403, 'Denied'], ['yes', 200, 'example']]) {
    const result = execute(control, {request: {path: requestPath}, fixtures: {[policyUrl]: {body: policy}}});
    assert.equal(result.outboundRequests.length, 1);
    assert.deepEqual([result.response.status, result.response.body], [status, body]);
  }
  console.log('ok - PULSE-00 returning route ownership, placement exclusions and cache-free admission control');
};
