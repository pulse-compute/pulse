'use strict';
// Copied into the isolated tarball consumer. No checkout product imports.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { createRequire } = require('node:module');
const { ids, hash } = require('./bundle.cjs');
const fixture = require('./consumer-fixture.cjs');
const root = fs.realpathSync(process.cwd()), output = path.resolve(process.argv[2]);
const jwk = JSON.parse(fs.readFileSync(process.argv[3]));
const installed = createRequire(path.join(root, 'package.json'));
function load(name) {
  assert(fs.realpathSync(installed.resolve(name)).startsWith(root + '/node_modules/'), 'Workspace product import');
  return installed(name);
}
const { resolveProject } = load('@pulse-compute/cli/project-config');
const { buildProject } = load('@pulse-compute/cli/project-execution');
const { inspectWasmFile } = load('@pulse-compute/wasm-guest-link');
const cells = [], artifacts = [];
for (const id of ids) {
  fixture.write(root, jwk);
  const config = { pulse: { entry: 'app.ts', ...(id === 'schema' || id === 'consumer' ? { schema: 'schemas.ts' } : {}), defaultProfile: 'fastly', strict: false,
    crypto: ['RS256', ...(id === 'mac' || id === 'consumer' ? ['HS256'] : [])] },
    fastly: { host: 'fastly', target: 'native', outDir: 'out/reality', fastly: { maxDurationMs: 15000,
      bindings: { secretStore: 'app_secrets', configStore: 'app_config', kv: { commands: 'commands', views: 'views', static: 'static' } } } } };
  if (id !== 'consumer') {
    const auth = JSON.stringify({ algorithms: ['RS256'], key: { type: 'jwks', keys: [jwk] } });
    const tail = id === 'mac'
      ? "const proof=await crypto.verifyMacText(ctx,ctx.req.url,ctx.req.header('x-proof')||'',{algorithm:'HS256',key:{type:'secret',binding:'INGRESS_KEY'}});return ctx.text(proof.status);"
      : id === 'schema' ? "const value=await ctx.req.json<{issued:number}>('proof.Time');return ctx.text(''+value.issued);"
        : "return ctx.text(identity.claims.sub||'');";
    fs.writeFileSync(path.join(root, 'app.ts'), `import {Pulse} from '@pulse-compute/pulse';import {jwt} from '@pulse-compute/jwt';import {crypto} from '@pulse-compute/crypto';const app=new Pulse({auto:true});app.post('/',async ctx=>{const identity=await jwt.verify(ctx,jwt.bearer(ctx.req),${auth});${tail}});app.error(async(error,ctx,next)=>ctx.text('denied',{status:401}));export default app;`);
  } else {
    let source = fs.readFileSync(path.join(root, 'app.ts'), 'utf8');
    source = source.replace('export default app;', `app.get('/api/check',async ctx=>{const key=ctx.req.header('x-command-id')||'item';const result=await ctx.kv<{value:string}>('commands').getVersioned(key);if(result.status!=='found')return ctx.text('missing',{status:404});return ctx.text(result.value.value);});export default app;`);
    fs.writeFileSync(path.join(root, 'app.ts'), source);
  }
  let source = fs.readFileSync(path.join(root, 'app.ts'), 'utf8');
  source = source.replace('export default app;', `app.get('/ready',async ctx=>ctx.text('composition-${id}'));export default app;`);
  fs.writeFileSync(path.join(root, 'app.ts'), source);
  fs.writeFileSync(path.join(root, '.pulse/config.ts'), `import {defineConfig} from '@pulse-compute/pulse';export default defineConfig((_scope)=>(${JSON.stringify(config)}));`);
  const built = buildProject(resolveProject({ cwd: root, profile: 'fastly' }));
  assert.equal(built.status, 'built');
  const dir = path.join(output, id); fs.mkdirSync(dir);
  fs.cpSync(built.outDir, path.join(dir, 'build'), { recursive: true });
  for (const file of ['app.ts', 'schemas.ts', '.pulse/config.ts']) fs.copyFileSync(path.join(root, file), path.join(dir, path.basename(file)));
  const wasm = fs.readFileSync(path.join(dir, 'build/bin/main.wasm'));
  const module = new WebAssembly.Module(wasm);
  assert(WebAssembly.Module.imports(module).every(i => i.module === 'env' || i.module.startsWith('fastly_') || i.module === 'wasi_snapshot_preview1'), 'Unexpected host import');
  const audit = inspectWasmFile(path.join(dir, 'build/bin/main.wasm'), { workDirectory: dir, label: 'final' });
  assert.equal(audit.hasStart, false); assert.equal(audit.instructions.memoryGrow, 0);
  assert.deepEqual(audit.memoryTypes, [{ minimumPages: 32, maximumPages: 32, shared: false }]);
  fs.writeFileSync(path.join(dir, 'audit.json'), JSON.stringify(audit, null, 2) + '\n');
  // Ordinary installed builds retain production guest-link/final audits.
  cells.push({ id, file: id + '/build/bin/main.wasm', sha256: hash(wasm), bytes: wasm.length, memoryBytes: 2097152,
    buildManifestSha256: hash(fs.readFileSync(path.join(dir, 'build/pulse-build.json'))) });
  console.log('Built installed Fastly Native ' + id);
}
function visit(dir, prefix = '') {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = prefix + e.name;
    if (e.isDirectory()) visit(path.join(dir, e.name), file + '/');
    else artifacts.push({ file, sha256: hash(fs.readFileSync(path.join(dir, e.name))) });
  }
}
for (const id of ids) visit(path.join(output, id), id + '/');
for (const file of Object.keys(require.cache)) assert(!file.includes('/pulse/wasm/') && !file.includes('/pulse/packages/'), 'Checkout product loaded');
fs.writeFileSync(path.join(output, 'build.json'), JSON.stringify({ cells, artifacts }, null, 2) + '\n');
