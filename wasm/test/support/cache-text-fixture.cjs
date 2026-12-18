'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const compiler = require('../../packages/compiler/src/canonical-project-compiler');
const { buildCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan');

module.exports = function cacheFixture(alternate, execute = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-returning-'));
  const dir = path.resolve(__dirname, '../fixtures/returning-cache');
  const name = alternate?.name || require(dir + '/package.json').name;
  const pkg = path.join(root, 'node_modules', name);
  if (alternate?.install) alternate.install(dir, pkg);
  else {
    fs.cpSync(dir, pkg, { recursive: true });
    if (!execute || alternate) fs.rmSync(path.join(pkg,'runtime'), { recursive:true, force:true });
  }
  if (alternate?.definitions) {
    const symbols = Object.keys(alternate.definitions);
    const write = (file, value) => fs.writeFileSync(path.join(pkg,file),value);
    const product = require(dir + '/pulse.package.json');
    write('package.json',JSON.stringify({ ...require(dir + '/package.json'),name }));
    write('pulse.package.json',JSON.stringify({ ...product,npmPackage:name,contractId:'outside.sensor',ownership:{...product.ownership,profileFragment:'sensor'},
      authoring:{namespace:'sensor',import:name,symbols},targets:{...product.targets,
        native:{...product.targets.native,lowerableSubpath:name}} }));
    write('definitions.cjs','module.exports = ' + JSON.stringify(alternate.definitions));
    write('index.js', symbols.map(s => 'export function ' + s + '() { throw Error("PULSE_HOST_EXTENSION_TARGET"); }').join('\n'));
    write('index.d.ts', alternate.types || 'export function sample(ctx: object, channel: number): Promise<{status:"ready", ok:boolean}>;');
    if (alternate.runtime) {
      fs.mkdirSync(path.join(pkg, 'runtime'));
      for (const [operation, source] of Object.entries(alternate.runtime)) write('runtime/' + operation + '.as.ts', source);
    }
  }
  fs.mkdirSync(path.join(root, 'node_modules/@pulse-compute'), { recursive: true });
  fs.symlinkSync(path.resolve(__dirname,'../../packages/contracts'), path.join(root,'node_modules/@pulse-compute/wasm-contracts'), 'junction');
  const builder = require(path.join(pkg, 'builder.cjs'));
  const artifacts = Object.keys(require(path.join(pkg, 'definitions.cjs'))).map(builder.contribution);
  function compile(body, router = false, imports = 'lookup, fill, cancel') {
    const app = router
      ? `import { Router } from '@pulse-compute/runtime'; const app = new Router();
         app.get('/health',async ctx=>ctx.text('ok'));
         app.get('/page',async ctx=>{ ${body} }); export default app;`
      : `export default async function handler(ctx) { ${body} }`;
    return compileSource(`import { ${imports} } from '${name}';\n${app}`);
  }
  function compileSource(source, planOptions) {
    const file = path.join(root, 'app.ts');
    fs.writeFileSync(file, source);
    const compiled = compiler.compileCanonicalProject(file, { rootDir: root, workspaceRoot: path.resolve(__dirname,'../../..'),
      packageDirs: [pkg], strict: true });
    return { plan: buildCanonicalNativePlan(compiled, planOptions), options: { maxDurationMs: 1000,
      realizationArtifacts: compiler.packageRealizationArtifactsForCompiled(compiled) } };
  }
  return { root, pkg, builder, compile, compileSource, artifacts, name, close: () => fs.rmSync(root,{recursive:true,force:true}) };
};
