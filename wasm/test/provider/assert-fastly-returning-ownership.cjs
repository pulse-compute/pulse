'use strict';

const assert = require('node:assert/strict');

// Exercise the same key and host handle across independent Wasm instances.
// Keep all operations in ordinary handler code, with multiple sites per operation.
module.exports = function checkOwnership(fixture, compile, run) {
  const compiled = fixture.compile(`
    const key = 'px:a:b:c:d:e:f:g';
    const wrong = 'px:a:b:c:d:e:f:G';
    if (ctx.req.path === '/follow') {
      const joined = await ctx.fetch('https://origin.test/join').text();
      if (joined !== 'ok') return ctx.text('unexpected');
    }
    const found = await lookup(ctx,key);
    if (found.status === 'hit') return ctx.text('hit:' + found.text);
    if (found.status === 'miss') {
      if (ctx.req.path === '/second') {
        const second = await lookup(ctx,wrong);
        const first = await cancel(ctx,key,found.claim);
        return ctx.text(second.code + ':' + first.status);
      }
      if (ctx.req.path === '/wrong') {
        const rejected = await fill(ctx,wrong,found.claim,'other',2);
        const refused = await cancel(ctx,wrong,found.claim);
        return ctx.text(rejected.code + ':' + refused.code);
      }
      if (ctx.req.path === '/cancel') {
        const released = await cancel(ctx,key,found.claim);
        const repeated = await cancel(ctx,key,found.claim);
        const stale = await fill(ctx,key,found.claim,'late',2);
        return ctx.text(released.status + ':' + repeated.code + ':' + stale.code);
      }
      const text = await ctx.fetch('https://origin.test/value').text();
      if (ctx.req.path === '/early') return ctx.text('early');
      // Deliberate substitution of the branded result field in untyped application code.
      if (ctx.req.path === '/copy') found.claim = text;
      if (ctx.req.path === '/recover') {
        const denied = await fill(ctx,wrong,found.claim,'wrong',2);
        if (denied.code !== 'claim') return ctx.text('unexpected');
      }
      const saved = await fill(ctx,key,found.claim,text,2);
      if (saved.status === 'error') return ctx.text(saved.code);
      if (ctx.req.path === '/duplicate') {
        const duplicate = await fill(ctx,key,found.claim,'duplicate',2);
        const late = await cancel(ctx,key,found.claim);
        return ctx.text(saved.status + ':' + duplicate.code + ':' + late.code);
      }
      return ctx.text(saved.status + ':' + text);
    }
    return ctx.text(found.status);`);
  const lookup = compiled.plan.effects.findIndex(e=>e.operation === 'lookup');
  assert(lookup > 0);
  const native = compile(compiled);
  const miss = {state:8, cancel:true};
  run(native,'hit:cached',{fetches:0});
  run(native,'claim:cancelled',{...miss,path:'/second',fetches:0});
  run(native,'claim:claim',{...miss,path:'/wrong',fetches:0});
  run(native,'cancelled:claim:claim',{...miss,path:'/cancel',fetches:0});
  run(native,'early',{...miss,path:'/early',fetches:1});
  // An equal string returned by the origin has no invocation-local identity.
  run(native,'claim',{...miss,path:'/copy',text:'<>',fetches:1});
  run(native,'claim',{...miss,path:'/copy',text:'first',fetches:1});
  run(native,'filled:origin',{state:8,path:'/recover',commit:'origin',fetches:1});
  run(native,'filled:claim:claim',{state:8,path:'/duplicate',commit:'origin',fetches:1});
  run(native,'Bad Gateway',{...miss,transportFailure:true,fetches:1});
  run(native,'insert',{state:8,insertFailure:true,fetches:1});
  const retry = run(native,'filled:origin',{state:8,commit:'origin',fetches:1});
  assert.equal(retry.instance.exports.pulse_set_effect_result(lookup,1),0);
  run(native,'hit:origin',{hit:'origin',fetches:0});
  console.log('ok - CACHE-03A invocation-local ownership, one consumption, cancellation, transport failure and retry');
  if (process.env.PULSE_VICEROY_BIN) {
    require('./assert-fastly-returning-competition.cjs')(native).catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
  } else console.log('skip - set PULSE_VICEROY_BIN for the local returning competition proof');
};
