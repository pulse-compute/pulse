'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {upstream, variant, probe, sha} = require('./variants.cjs');
const read = file => fs.readFileSync(file, 'utf8');
const save = fs.writeFileSync;

function run(cwd, ...args) {
  const r = spawnSync(process.execPath, ['--no-global-search-paths', ...args],
    {cwd, encoding:'utf8', timeout:180000, maxBuffer:64*1024*1024});
  if (r.error) throw r.error;
  assert.equal(r.status, 0, (r.stderr || r.stdout).slice(0,1800));
}

function moduleInfo(file) {
  const bytes = fs.readFileSync(file);
  const mod = new WebAssembly.Module(bytes);
  return {bytes:bytes.length, sha256:sha(bytes), imports:WebAssembly.Module.imports(mod),
    exports:WebAssembly.Module.exports(mod)};
}

function build(root, consumer, checkout, sdk) {
  const {common, constants} = upstream(checkout);
  const modules = path.join(consumer, 'node_modules');
  const cli = path.join(modules, '@pulse-compute/cli/bin/pulse.js');
  const asc = path.join(modules,'assemblyscript/bin/asc.js');
  const version = require(path.join(modules, 'assemblyscript/package.json')).version;
  assert.equal(version, '0.28.18');
  const support = path.join(modules, '@pulse-compute/wasm-build-support/src');
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(root, '.pulse'));
  fs.symlinkSync(modules, path.join(root,'node_modules'), 'junction');
  fs.copyFileSync(path.join(consumer,'package.json'), path.join(root,'package.json'));
  const config = {pulse:{entry:'app.ts', defaultProfile:'bench', strict:false, crypto:['SHA-256']},
    bench:{host:'fastly',target:'native',schemas:{maxBytes:12648448},outDir:'out',fastly:{build:{name:'digest-reader'}}}};
  save(path.join(root,'.pulse/config.ts'), `import {defineConfig} from '@pulse-compute/pulse'
export default defineConfig((_scope) => (${JSON.stringify(config)}))
`);
  save(path.join(root,'app.ts'), `import {Pulse} from '@pulse-compute/pulse'
import {crypto} from '@pulse-compute/crypto'
const app = new Pulse({auto:true})
app.post('/digest',async ctx => {
  const input = await ctx.req.json<{text:string}>()
  const result = await crypto.digestText(ctx,input.text)
  return ctx.json(result)
})
export default app
`);
  run(root, cli, 'build', '--json');
  const original = read(path.join(root,'out/src/main.as.ts'));
  const stock = moduleInfo(path.join(root,'out/bin/main.wasm'));
  const flags = ['--runtime','stub','--noAssert','--optimize','--transform',
    path.join(support,'native-retention-transform.cjs'),'--runPasses','merge-similar-functions',
    '--optimizeLevel','3','--shrinkLevel','2','--maximumMemory','4096',
    '--use','abort=fastly-native-platform-capabilities.as/__pulse_fastly_abort'];
  const info = {node:process.version, assemblyscript:version, source:sha(original), cliWasm:stock.sha256,
    flags:flags.map(f=>f.replace(support,'<build-support>')), builds:{}};
  fs.mkdirSync(path.join(root,'utils'));
  save(path.join(root,'utils/const.ts'), constants);
  const main = 'fastly-native-platform-capabilities.as.ts';
  for (const name of ['stock','blocks','scalar','scoped']) {
    const {source, scalar} = variant(original, name, common);
    if (scalar) save(path.join(root,'scalar.ts'), scalar);
    for (const timed of [false,true]) {
      const id = name + (timed ? '-probe' : '');
      const file = path.join(root, id+'.wasm');
      save(path.join(root,main), timed ? probe(source) : source);
      run(root, asc, main, '--outFile', file, ...flags);
      const meta = moduleInfo(file);
      if (id === 'stock') assert.equal(meta.sha256, stock.sha256, 'stock must reproduce installed CLI bytes');
      const baseline = timed && name !== 'stock' ? info.builds['stock-probe'] : stock;
      if (!timed || name !== 'stock') {
        assert.deepEqual(meta.imports, baseline.imports);
        assert.deepEqual(meta.exports, baseline.exports);
      }
      info.builds[id] = meta;
      console.log('built', id, meta.bytes);
    }
  }
  if (sdk) {
    const file = path.join(root,'web.wasm');
    run(root, path.join(sdk,'dist/cli/js-compute-runtime-cli.js'), path.join(__dirname,'web.mjs'), file);
    info.sdk = require(path.join(sdk,'package.json')).version;
    info.builds.web = moduleInfo(file);
  }
  save(path.join(root,'builds.json'),JSON.stringify(info,null,2)+'\n');
}
if (require.main === module) build(...process.argv.slice(2).map(p=>path.resolve(p)));
module.exports = {build, moduleInfo};
