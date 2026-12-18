'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { CANONICAL_PROVIDER_CAPABILITIES } = require('../../packages/contracts/src/provider/canonical-provider');
const { createLauncherObservation } = require('../../../packages/provider-node/src/server/observation.js');
const { compileCanonicalSource } = require('../../packages/compiler/src/canonical-api-compiler');
const { buildCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan');
const { compileCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-compiler');
const { executeCanonicalNativeModule } = require('../../packages/host-runtime/src/runtime/canonical-native-host');
const { createNodeProviderAdapter } = require('../../../packages/provider-node/src/runtime/canonical-api-runtime');
const { executeConditionalKv } = require('../../../packages/runtime/src/internal/conditional-kv');
const turn = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return {promise,resolve,reject}; };
const create = extra => createLauncherObservation({target:'native',maxConcurrentRequests:1,maxObservationsPerRequest:64,...extra});

module.exports = async function productionObservation() {
  const native = compileCanonicalNativePlan(buildCanonicalNativePlan(compileCanonicalSource(
    `export default async function handler(ctx){const value=await ctx.config.get('private');return ctx.text(value)}`,
    {requireAsync:true,strict:false})), {cwd:path.resolve(__dirname,'../../..'),emitWat:false});
  const unhandled = [], onUnhandled = error => unhandled.push(error);
  process.on('unhandledRejection', onUnhandled);
  try {
    for (const failure of [false, true, 'sync']) {
      const events = [], monitor = create({onObservation:event=>events.push(event)}), scope = monitor.begin(1);
      const disposal = deferred(), body = deferred();
      const base = createNodeProviderAdapter({config:{private:'result'}});
      const adapter = {...base,
        dispatchEffect(effect, execution) {
          execution.registerResponseBody(new ReadableStream({cancel(){return body.promise;}}));
          return base.dispatchEffect(effect, execution);
        },
        disposeExecution(execution) {
          base.disposeExecution(execution);
          if (failure === 'sync') throw new Error('private cleanup error');
          return disposal.promise;
        }
      };
      const result = await executeCanonicalNativeModule(native,{providerAdapter:adapter,executionObserver:scope});
      assert.equal(result.response.body,'result','HTTP response must not wait for disposal');
      scope.finish({failed:false,status:200});
      assert.equal(monitor.snapshot().cleanup.pending,failure === 'sync' ? 1 : 2);
      assert.equal(monitor.hasCapacity(),false);
      if (failure === true) disposal.reject(new Error('private cleanup error'));
      else disposal.resolve();
      if (failure === 'sync') body.reject(new Error('private body cleanup error')); else body.resolve(); await turn();
      assert.equal(monitor.snapshot().cleanup.pending,0);
      assert.equal(monitor.snapshot().cleanup.failed,failure === 'sync' ? 2 : failure ? 1 : 0);
      assert.equal(monitor.snapshot().ownedRequests,0);
      assert.equal(monitor.hasCapacity(),true);
      assert.ok(events.some(e=>e.type==='cleanup-settled' && e.late));
      assert.ok(!JSON.stringify(events).includes('private'));
    }
    // Only exact allowlist matches may reach observers, including on failure.
    for (const target of ['native', 'javascript']) {
      const events = [];
      const monitor = create({ target, onObservation: event => events.push(event) });
      const scope = monitor.begin(1);
      const expected = [];
      for (const [kind, label] of [
        ['crypto.verifyMacText', 'crypto.verifyMacText'],
        ['kv.getVersioned', 'kv.getVersioned'],
        ['private arbitrary kind', 'other'],
        ['kv.getVersioned.private', 'other']
      ]) {
        if (label !== 'other') assert.ok(CANONICAL_PROVIDER_CAPABILITIES.includes(kind));
        const failure = new Error('private provider failure');
        assert.equal(scope.effect(kind, () => 'private value'), 'private value');
        assert.throws(() => scope.effect(kind, () => { throw failure; }), error => error === failure);
        await assert.rejects(scope.effect(kind, async () => { throw failure; }), error => error === failure);
        expected.push([label, 'completed'], [label, 'failed'], [label, 'failed']);
      }
      scope.finish({ failed: false, status: 200 });
      assert.deepEqual(events.filter(e => e.type === 'effect-started').map(e => e.kind),
        expected.map(([label]) => label));
      assert.deepEqual(events.filter(e => e.type === 'effect-settled').map(e => [e.kind, e.outcome]), expected);
      const snapshot = monitor.snapshot();
      assert.doesNotMatch(JSON.stringify([events, snapshot]), /private/);
      assert.equal(snapshot.effects.settled, expected.length);
      assert.equal(snapshot.effects.failed, 8);
      assert.equal(snapshot.effects.pending, 0);
      assert.equal(snapshot.ownedRequests, 0);
    }
    // Primary execution failure survives both synchronous and asynchronous
    // disposal failures; observing cleanup must never replace it.
    for (const asynchronous of [false,true]) {
      const monitor=create(), scope=monitor.begin(1), base=createNodeProviderAdapter();
      await assert.rejects(executeCanonicalNativeModule(native,{executionObserver:scope,providerAdapter:{...base,
        dispatchEffect(){throw new Error('primary failure');},
        disposeExecution(){if(asynchronous)return Promise.reject(new Error('cleanup failure'));throw new Error('cleanup failure');}
      }}),/primary failure/);
      scope.finish({failed:true,status:500}); await turn();
      assert.equal(monitor.snapshot().cleanup.failed,1);
      assert.equal(monitor.snapshot().effects.failed,1);
      assert.equal(monitor.snapshot().ownedRequests,0);
    }
    // Conditional KV may return an uncertain outcome before its transport has
    // settled. Keep that work charged and report uncertainty without identifiers.
    {
      const events=[], monitor=create({onObservation:e=>events.push(e)}), scope=monitor.begin(1);
      const controller=new AbortController(), dispatch=deferred(), accepted=deferred();
      const result=executeConditionalKv({kind:'kv.insertIfAbsent',namespace:'private',key:'hidden',value:{secret:'value'}},
        () => () => {accepted.resolve();return dispatch.promise;},
        {signal:controller.signal,executionObserver:scope});
      await accepted.promise; controller.abort();
      await assert.rejects(result,{code:'PULSE_RUNTIME_EFFECT_ABORTED'});
      scope.finish({failed:true,status:504});
      assert.equal(monitor.snapshot().effects.pending,1);
      assert.ok(events.some(e=>e.type==='write-outcome' && e.mayHaveCommitted));
      dispatch.resolve({status:'stored',generation:'generation'}); await turn();
      assert.equal(monitor.snapshot().ownedRequests,0);
      for(const secret of ['private','hidden','value','generation']) assert.ok(!JSON.stringify(events.map(({generation,...event})=>event)).includes(secret));
    }
    // HEAD suppression starts cancellation before ordinary execution cleanup;
    // its pending promise must already belong to the request at that point.
    {
      const response = require('../../../packages/runtime/src/internal/response');
      const monitor=create(), scope=monitor.begin(1), pending=deferred();
      const wrapped=response.normalizeFetchResponse(new Response(new ReadableStream({cancel(){return pending.promise;}})),{executionObserver:scope});
      const suppressed=await response.fetchResponseToResponse(wrapped,'HEAD');
      assert.equal(suppressed.body,null);
      scope.finish({failed:false,status:200});
      assert.equal(monitor.snapshot().cleanup.pending,1);
      pending.resolve();await turn();assert.equal(monitor.snapshot().ownedRequests,0);
    }
    // Observer delivery has no growing queue. A hostile thenable or callback
    // cannot escape; a slow observer has one outstanding delivery at most.
    {
      const pending=deferred(); let calls=0;
      const monitor=create({onObservation(){calls++;return pending.promise;}}), scope=monitor.begin(1);
      for(let i=0;i<100;i++) scope.effect('private arbitrary kind',()=>42);
      scope.finish({failed:false,status:200});
      assert.equal(calls,1); assert.equal(monitor.snapshot().effects.settled,100);
      assert.equal(monitor.snapshot().observationsDropped,200);
      pending.reject(new Error('observer')); await turn();
      assert.equal(monitor.snapshot().observerErrors,1);
      assert.equal(monitor.snapshot().ownedRequests,0);
    }
    {
      let calls=0;
      const monitor=create({maxObservationsPerRequest:0,onObservation(){calls++;return {get then(){throw new Error('then');}};}});
      const scope=monitor.begin(1);
      scope.effect('fetch',()=>undefined); scope.finish({failed:false,status:200});
      assert.equal(calls,1); assert.equal(monitor.snapshot().observerErrors,1);
      assert.equal(monitor.snapshot().observationsDropped,2);
    }
    await turn(); assert.deepEqual(unhandled,[]);
    console.log('ok - production observation: delayed/rejected disposal, body ownership, primary failure, conditional uncertainty, bounded observer delivery');
  } finally { process.off('unhandledRejection',onUnhandled); }
};
