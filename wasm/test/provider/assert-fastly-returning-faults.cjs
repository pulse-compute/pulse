'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const contract = require('../../packages/contracts/src/provider/host-extension');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities');
const createFixture = require('../support/cache-text-fixture.cjs');

// A disposable fault package. Only this build contains the deliberate trap.
// The handler authorizes first and falls back to the origin on a cache error.
function build(fixture) {
  const file = path.join(fixture.pkg,'runtime/fill.as.ts');
  const source = fs.readFileSync(file,'utf8');
  const start = '  const h = takeClaim(key, claim)';
  assert(source.includes(start));
  fs.writeFileSync(file,source.replace(start,'  if (text == "test-trap") unreachable()\n' + start));
  const {plan,options} = fixture.compile(`
    const revision = await ctx.fetch('https://origin.test/current').text();
    if (revision === 'none') return ctx.text('denied',{status:403});
    const key = 'px:a:b:c:d:e:f:' + revision;
    const found = await lookup(ctx,key);
    if (found.status === 'hit') return ctx.text(found.text);
    if (found.status === 'error' && ctx.req.path === '/detail')
      return ctx.text(found.code + ':' + found.outcome);
    if (found.status === 'miss' && ctx.req.path === '/cancel') {
      const stopped = await cancel(ctx,key,found.claim);
      if (stopped.status === 'error') return ctx.text(stopped.code + ':' + stopped.outcome);
      return ctx.text(stopped.status);
    }
    const text = await ctx.fetch('https://origin.test/value').text();
    if (text === '') return ctx.text('empty',{status:502});
    if (found.status === 'miss') {
      if (ctx.req.path === '/invalid') {
        const bad = await fill(ctx,key,found.claim,text,0);
        return ctx.text(bad.code + ':' + bad.outcome);
      }
      if (ctx.req.path === '/wrong') {
        const wrong = await fill(ctx,key+'x',found.claim,text,2);
        return ctx.text(wrong.code + ':' + wrong.outcome);
      }
      const saved = await fill(ctx,key,found.claim,text,2);
      if (saved.status === 'error' && ctx.req.path === '/detail')
        return ctx.text(saved.code + ':' + saved.outcome);
    }
    return ctx.text(text);`);
  const rows = adapter.policy(adapter.select(plan,options),[]).contributions;
  const bindings = {backends:{'https://origin.test':'origin'},returningSha256:contract.returning.grant(rows)};
  // A provider test observer repeats a real accepted completion while the
  // request is still live. Run before the returning after-hook clears its slot.
  const site = plan.effects.findIndex(e=>e.operation==='lookup');
  assert(site >= 0);
  const lifecycleServices = [{
    point:'effect.deliver', owner:'test.duplicate', order:1, before:'  // observe delivery',
    after:`  if (effect == ${site} && __pulse_fastly_request_path == "/duplicate") {
      if (accepted != 1 || __pulse_returning_ticket <= 0 ||
          __pulse_invocation_settle(effect, __pulse_returning_ticket, result) != 0 ||
          __pulse_fastly_error_stage != 171) unreachable()
      // Reuse the lifecycle harness's unused JWT counter in this test build.
      __pulse_fastly_jwt_schema_calls++
    }`
  }];
  const native = platform.compileFastlyNativePlatformCapabilitiesPlan(plan,{...options,bindings,lifecycleServices});
  return {native,plan,options,sha256:createHash('sha256').update(native.wasm).digest('hex')};
}

function audit({native,plan,options,sha256}, legacy) {
  const ext = native.manifest.hostExtensions;
  assert.equal(ext.finalWasmSha256,sha256);
  const policy = ext.importPolicy;
  const names = contract.auditWasm(native.wasm,policy).observedImports
    .filter(i=>i.module==='fastly_cache').map(i=>i.name).sort();
  assert.deepEqual(names,['close','get_body','get_length','get_state','transaction_cancel','transaction_insert','transaction_lookup']);
  const artifacts = options.realizationArtifacts.filter(a=>a.kind==='host-extension');
  const lookup = artifacts.find(a=>a.data.operation==='lookup');
  const reject = (code,fn) => assert.throws(fn,{code:'PULSE_HOST_EXTENSION_'+code});
  // Reproduce the stock target in shallow CI checkouts. For historical
  // qualification also exercise the pinned, unmodified CACHE-00 reader.
  const stock = {...adapter.ADMISSION,services:[contract.TERMINAL_SERVICE]};
  reject('PROTOCOL',()=>contract.select(plan.effects,artifacts,{...adapter.TARGET,hostExtensions:stock}));
  if (legacy) {
    reject('PROTOCOL',()=>legacy.normalizeAdmission(adapter.ADMISSION));
    reject('INVALID',()=>legacy.normalizeContribution(lookup));
  }
  reject('PROTOCOL',()=>contract.normalizeAdmission({...stock,services:['arbitrary']}));
  reject('TARGET',()=>contract.select(plan.effects,artifacts,{...adapter.TARGET,provider:'node'}));
  reject('CONFLICT',()=>contract.select(plan.effects,[...artifacts,{...lookup,id:lookup.id+'-other'}],adapter.TARGET));
  const grouped = structuredClone(plan);
  grouped.effects.find(e=>e.kind==='host.extension').grouped = true;
  reject('PLACEMENT',()=>adapter.select(grouped,options));
  for (const field of ['source','runtime']) {
    const changed = structuredClone(lookup);
    changed.data[field] += ' ';
    reject('SOURCE',()=>contract.normalizeContribution(changed));
  }
  const baseline = policy.permittedImports.filter(i=>i.module!=='fastly_cache');
  // Rebuild the entire declaration, including both digests. The final Wasm
  // signature must disagree even when every policy hash is self-consistent.
  const wrong = structuredClone(artifacts);
  const row = wrong.find(a=>a.data.operation==='fill');
  row.data.definition.imports[0].parameters.push('i32');
  row.data = contract.returning.binding(row.data.definition,row.data.entry,row.data.runtime);
  const conflict = contract.composeImportPolicy(baseline,wrong);
  reject('SIGNATURE',()=>contract.auditWasm(native.wasm,conflict));
  const omitted = contract.composeImportPolicy(baseline,[lookup]);
  reject('IMPORT',()=>contract.auditWasm(native.wasm,omitted));
  console.log('ok - CACHE-03B 8 admission and binary audit rejections, pinned reader:',!!legacy,sha256);
}

async function main(legacy) {
  const fixture = createFixture(null,true);
  try {
    const built = build(fixture);
    audit(built,legacy);
    require('./assert-fastly-returning-injection.cjs')(built);
    if (process.env.PULSE_VICEROY_BIN) await require('./assert-fastly-returning-waits.cjs')(built);
    else console.log('skip - local blocked-waiter and trap proof requires PULSE_VICEROY_BIN');
  } finally { fixture.close(); }
}
if (require.main === module) main().catch(error=>{ console.error(error); process.exitCode=1; });
module.exports = {main};
