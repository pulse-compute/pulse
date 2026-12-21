'use strict';
// Exercise private route ownership through the ordinary application dispatcher.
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

  // Keep a placement failure separate from a missing grant or host binding.
  function invalid(plan, options, change, placementReason) {
    const broken = structuredClone(plan);
    change(broken);
    assert.throws(() => adapter.select(broken, options), err => {
      assert.equal(err.code, 'PULSE_HOST_EXTENSION_PLACEMENT');
      assert.equal(err.detail.placementReason, placementReason);
      assert.equal(err.detail.sourceBasis, 'authored-entry');
      assert.equal(err.detail.loc.file, 'leaf.ts');
      return true;
    });
  }
  const hit = 'start select acquire state length body read read read read readerClose close';
  const fill = 'start select acquire state insert write publish close';
  for (const [source, imports, kinds, eligibility] of [
    [mount, ['child'], ['mount', 'route']],
    [`app.use(async (ctx,next) => { ctx.state.set('family','read'); return next(); });
      app.mount('${prefix}', child, {state:'family', equals:'read'});`, ['child'], ['use', 'mount', 'route'],
      {state:'family', equals:'read'}],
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
      invalid(plan, options, p => p.routing.entries[0].parentContinueIndex++, 'mount-range');
      invalid(plan, options, p => p.routing.entries[0].childRouter = 'other', 'router-layout');
      invalid(plan, options, p => p.routing.entries[0].eligibility = { state: 'x' }, 'mount-selector');
    }
    if (source === composed) {
      invalid(plan, options, p => p.stages[0].registrations[0].nextIndex++, 'stage-registration');
      invalid(plan, options, p => p.routing.entries[4].kind = 'lifecycle', 'router-entry');
      invalid(plan, options, p => p.handlers.push(p.handlers[0]), 'route-owner');
      invalid(plan, options, p => p.handlers[0].handlerId = 'foreign', 'route-owner');
      invalid(plan, options, p => p.effects[1].routerEntryIndex = 1, 'route-owner');
      invalid(plan, options, p => p.continuations[1].applicationEntryIndex = 1, 'route-resume');
      invalid(plan, options, p => p.continuations[1].stateIndex = p.continuations[2].stateIndex, 'route-resume');
      invalid(plan, options, p => p.states[2].effectIds = p.states[3].effectIds, 'route-resume');
      invalid(plan, options, p => {
        p.locals.find(l => l.id === p.effects[1].result.localId).scopeId = p.stages[0].id;
      }, 'result-binding');
      assert.throws(() => platform.generateFastlyNativePlatformCapabilitiesAssemblyScript(plan,
        {...options, bindings: {backends}}), {code:'PULSE_HOST_EXTENSION_BINDING'});
    }
    const built = compile({plan, options});
    assert.equal(built.manifest.hostExtensions.contributions.length, 2);
    if (kinds.includes('use') && !eligibility) {
      const admission = fixture => ({path: requestPath, fixtures: {[policyUrl]: fixture}, expectedRequests: 1});
      check(built, admission({body: 'no'}), 403, 'Denied', '');
      check(built, admission({body: 'yes'}), 200, 'Featured', fill);
      check(built, {...admission({body: 'yes'}), leader: 'fill'}, 200, 'Featured', hit);
      check(built, admission({body: 'no'}), 403, 'Denied', '');
      if (source === composed) check(built, admission({transportStatus: 1}), 503, 'Failed', '');
    } else if (eligibility && kinds[0] === 'mount') {
      check(built, {path: requestPath}, 404, 'Not Found', '');
    } else {
      check(built, {path: requestPath, leader: 'fill'}, 200, 'Featured', hit);
      check(built, {path: requestPath}, 200, 'Featured', fill);
    }
  }

  // GET registrations that call next() run in the dispatcher. They can
  // select or deny a request, but cannot own the later cache continuation.
  fs.writeFileSync(path.join(fx.root, 'selector.ts'), `import {Router} from '@pulse-compute/runtime';
    const selector = new Router();
    selector.get('/elsewhere', async (ctx, next) => next());
    selector.get('/:id', async (ctx, next) => {
      if (ctx.param('id') === 'blocked') return ctx.text('Blocked', {status:403});
      ctx.state.set('selected', 'yes');
      return next();
    });
    export default selector;`);
  const selectedRoute = `app.mount('${prefix}', selector);
    app.mount('${prefix}', child, {state:'selected', equals:'yes'}); ${error}`;
  {
    const {plan, options} = project(fx, selectedRoute, ['selector', 'child']);
    const entries = plan.routing.entries;
    assert.deepEqual(entries.map(e => e.kind), ['mount', 'route', 'route', 'mount', 'route', 'error']);
    const selector = entries[2], owner = entries[4];
    assert.equal(selector.path, owner.path);
    assert.equal(selector.method, owner.method);
    assert.equal(selector.nativeBody, undefined);
    assert.equal(owner.nativeBody.family, 'terminal-route');
    assert.deepEqual(plan.handlers.map(h => h.id), [owner.stableId]);
    const site = plan.effects.find(e => e.kind === 'host.extension');
    assert.equal(site.routerEntryStableId, owner.stableId);
    const built = compile({plan, options});
    check(built, {path: prefix + '/blocked'}, 403, 'Blocked', '');
    check(built, {path: '/unmatched'}, 404, 'Not Found', '');
    check(built, {path: requestPath}, 200, 'Featured', fill);
    check(built, {path: requestPath, leader: 'fill'}, 200, 'Featured', hit);
    invalid(plan, options, p => { delete p.routing.entries[4].nativeBody; }, 'route-owner');
    invalid(plan, options, p => { p.routing.entries[2].nativeBody = owner.nativeBody; }, 'route-owner');
    invalid(plan, options, p => { p.routing.entries[2].stableId = entries[1].stableId; }, 'router-layout');
    invalid(plan, options, p => { p.entry.body.push({kind:'handler-call', handlerId:selector.stableId}); }, 'route-owner');
    invalid(plan, options, p => { p.entry.body.push({kind:'effect', effectId:site.id}); }, 'route-owner');
    invalid(plan, options, p => {
      p.entry.body.push({kind:'read-loop', body:[{kind:'effect-group', effectIds:[site.id]}]});
    }, 'route-owner');
    invalid(plan, options, p => {
      p.continuations.find(c => c.id === site.continuationId).routerEntryStableId = selector.stableId;
    }, 'route-resume');
    invalid(plan, options, p => {
      p.locals.find(l => l.id === site.result.localId).scopeId = selector.stableId;
    }, 'result-binding');
    assert.throws(() => platform.generateFastlyNativePlatformCapabilitiesAssemblyScript(plan,
      {...options, bindings: {backends}}), {code:'PULSE_HOST_EXTENSION_BINDING'});
  }

  // Even with a legitimate returning leaf, a lookup authored in the
  // continuing selector has no private owner and must fail placement.
  fs.writeFileSync(path.join(fx.root, 'inline.ts'), `import {Router} from '@pulse-compute/runtime';
    import {lookup} from '${fx.name}';
    const router = new Router();
    router.get('/:id', async (ctx, next) => {
      const result = await lookup(ctx, 'public:v1:en:home:highlight:text:small:r1');
      if (result.status === 'hit') return ctx.text(result.text);
      return next();
    });
    export default router;`);
  const inline = project(fx, `app.mount('${prefix}', inline); ${mount}`, ['inline', 'child']);
  assert.equal(inline.plan.handlers.length, 1);
  assert.deepEqual(inline.plan.effects.filter(e => e.kind === 'host.extension').map(e => e.routerEntryIndex), [1, 3, 3]);
  assert.throws(() => adapter.select(inline.plan, inline.options), err =>
    err.code === 'PULSE_HOST_EXTENSION_PLACEMENT' && err.detail.placementReason === 'route-owner');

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
  console.log('ok - returning route ownership, composed admission and cache-free control');
};
