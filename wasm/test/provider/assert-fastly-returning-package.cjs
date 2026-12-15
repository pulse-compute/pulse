'use strict';

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const assert = require('node:assert/strict');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const createFixture = require('../support/cache-text-fixture.cjs');

module.exports = function checkExternalPackage(fixture) {
  const { root, name, builder } = fixture;
  const source = `import { lookup as read, fill, cancel } from '${name}';
    async function test(ctx: object, key: string) {
      const result = await read(ctx, key);
      // @ts-expect-error A result must first be narrowed to a miss.
      result.claim;
      if (result.status === 'hit') return result.text;
      if (result.status === 'bypass') return result.reason;
      if (result.status === 'error') return result.outcome;
      // @ts-expect-error A host handle cannot be recovered from a miss.
      result.handle;
      // @ts-expect-error An ordinary string cannot authorize a fill.
      await fill(ctx, key, 'forged', 'value', 2);
      if (key === '') return cancel(ctx, key, result.claim);
      return fill(ctx, key, result.claim, key + 'value', 2);
    }`;
  const file = path.join(root, 'types.ts');
  fs.writeFileSync(file,source);
  const program = ts.createProgram([file], { strict:true, noEmit:true, types:[], target:ts.ScriptTarget.ES2022,
    module:ts.ModuleKind.ESNext, moduleResolution:ts.ModuleResolutionKind.Bundler });
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d=>d.messageText),[]);
  const parse = body => builder.build({ typescript:ts, sourceFile:ts.createSourceFile('app.ts',
    `import {lookup as read} from '${name}';\n${body}`, ts.ScriptTarget.Latest, true) });
  const shadow = parse(`async function handler(ctx) {
    { const read = other; const ignored = await read(ctx, 'x'); }
    const found = await read(ctx, 'y');
  }`);
  assert.equal(shadow.canonicalEffects.length,1);
  assert.equal(shadow.canonicalEffects[0].loc.start.line,4);
  assert.equal(parse("async function handler(ctx) { { const ctx = other; const bad = await read(ctx, 'x'); } }")
    .diagnostics[0].code,'PULSE_HOST_EXTENSION_PLACEMENT');

  for (const routed of [false,true]) {
    const compiled = fixture.compile(`const key = 'prefix:' + ctx.req.path;
      const result = await read(ctx, key);
      if (result.status === 'miss') {
        const write = await save(ctx, key, result.claim, 'text:' + ctx.req.path, 2);
        return ctx.text(write.status);
      }
      return ctx.text(result.status);`, routed, 'lookup as read, fill as save');
    const selected = adapter.select(compiled.plan, compiled.options);
    assert.deepEqual(selected.map(s=>s.effect.operation),['lookup','fill']);
    assert.equal(selected[1].effect.inputs[2].value.entries[2].value.valueKind,'string');
    const app = path.join(root,'app.ts');
    if (!routed) assert.equal(selected[0].effect.source.offset,fs.readFileSync(app,'utf8').indexOf('read(ctx'));
    else assert.throws(() => adapter.select(compiled.plan, {...compiled.options,maxDurationMs:0}),
      e => e.detail.sourceBasis === 'authored-entry' && e.detail.loc.start.line === 4);
    for (const body of [
      "return await read(ctx, 'x');", "const a = read(ctx, 'x');", "const a = await read(other, 'x');",
      "const a = await read(ctx);", "const a = await ctx.parallel([read(ctx, 'x')]);"
    ]) assert.throws(() => fixture.compile(body,routed,'lookup as read'), e => {
      const diagnostic = e.diagnostics?.[0];
      return diagnostic?.code === 'PULSE_HOST_EXTENSION_PLACEMENT' && diagnostic.loc.file === 'app.ts'
        && diagnostic.loc.start.offset === fs.readFileSync(app,'utf8').indexOf('read(');
    });
  }
  // Exercise a second external package through the compiler and provider.
  const sample = createFixture({ name:'@outside/sensor', definitions: {
    sample: { id:'sensor.v1', operation:'sample', inputs:[{name:'channel',type:'number'}],
      variants:[{status:'ready',fields:[{name:'ok',type:'boolean'}]}],
      imports:[{module:'sensor',name:'measure',parameters:['i64'],results:['f32']}] }
  } });
  try {
    const {plan,options} = sample.compile("const result = await sample(ctx, 7); return ctx.text(result.status);",false,'sample');
    const selected = adapter.select(plan,options);
    assert.equal(selected[0].artifact.package,sample.name);
    assert.deepEqual(adapter.policy(selected,[]).imports,sample.artifacts[0].data.imports);
    assert.throws(() => adapter.source(selected),{code:'PULSE_HOST_EXTENSION_TARGET'});
  } finally { sample.close(); }
  console.log('ok - CACHE-02A external package, typed locals, aliases, lexical scope, authored diagnostics and independent service');
};
