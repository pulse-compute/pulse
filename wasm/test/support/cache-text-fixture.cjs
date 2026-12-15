'use strict';

// Test-only trusted package. Reuse the external-package harness and compile
// real call arguments through the normal package operation seam.
const path = require('node:path');
const contract = require('../../packages/contracts/src/provider/host-extension');
const compiler = require('../../packages/compiler/src/canonical-project-compiler');
const { buildCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan');

module.exports = function cacheFixture() {
  const f = require('./host-extension-fixture.cjs')({ name: '@outside/cache-fixture' });
  const { binding, operations } = contract.cacheText;
  const artifacts = Object.keys(operations).map(operation => ({
    id: f.name + ':' + operation, package: f.name, contractId: f.contractId,
    version: contract.VERSION, kind: 'host-extension', mediaType: 'text/assemblyscript',
    data: binding(operation, '__fixture_' + operation)
  }));
  f.write('contributions.json', artifacts);
  f.write('builder.cjs', `exports.build = ({ typescript: ts, sourceFile: source }) => {
    const effects = [], artifacts = require('./contributions.json');
    const inputs = ${JSON.stringify(Object.values(operations).map(op => op.inputs))};
    function visit(node) {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'transfer') {
        const index = node.arguments.length === 2 ? 0 : node.arguments.length === 5 ? 1 : 2;
        const a = artifacts[index], offset = node.getStart(source), pos = source.getLineAndCharacterOfPosition(offset);
        effects.push({ version:'pulse.canonical-package-effect.v1', package:a.package, contractId:a.contractId,
          import:a.package, kind:'host.extension', providerKind:'host-extension', operation:a.data.operation,
          capability:'host.extension', providerRequirements:['host.extension'], result:'object', placement:'variable',
          loc:{file:source.fileName,start:{line:pos.line+1,column:pos.character+1,offset}}, range:{start:offset,end:node.getEnd()}, resource:{kind:'literal',value:a.data.service},payload:{},
          runtimeInputs:inputs[index].map((name,i)=>({name,argumentIndex:i+1,source:'package-call-argument'})) });
      }
      ts.forEachChild(node,visit);
    }
    visit(source);
    return {artifact:{version:'fixture.v1',status:'ok',contractId:artifacts[0].contractId,package:artifacts[0].package},
      canonicalEffects:effects, realizationArtifacts:artifacts, diagnostics:[],hasErrors:false};
  };`);
  function compile(body, router = false) {
    const app = router
      ? `import { Router } from '@pulse-compute/runtime'; const app = new Router();
         app.get('/health',async ctx=>ctx.text('ok'));
         app.get('/page',async ctx=>{ ${body} }); export default app;`
      : `export default async function handler(ctx) { ${body} }`;
    const file = path.join(f.root, 'app.ts');
    require('node:fs').writeFileSync(file, `import { transfer } from '${f.name}';\n${app}`);
    const compiled = compiler.compileCanonicalProject(file, { rootDir: f.root, workspaceRoot: path.resolve(__dirname,'../../..'),
      packageDirs: [f.pkg], strict: false });
    return { plan: buildCanonicalNativePlan(compiled), options: { maxDurationMs: 1000,
      realizationArtifacts: compiler.packageRealizationArtifactsForCompiled(compiled) } };
  }
  return { compile, artifacts, name: f.name, close: f.close };
};
