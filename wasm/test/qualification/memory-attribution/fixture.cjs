'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
module.exports=function prepare({root,output,project,keys,report,hash,save}) {

  fs.mkdirSync(path.join(project, 'node_modules/@pulse-compute'), { recursive: true });
  for (const p of require(path.join(root, 'release/pulse-release-manifest.json')).packages) fs.symlinkSync(path.join(root, p.dir), path.join(project, 'node_modules', p.name), 'dir');
  fs.symlinkSync(path.dirname(require.resolve('typescript/package.json')), path.join(project, 'node_modules/typescript'), 'dir');
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ private: true, dependencies: Object.fromEntries(require(path.join(root, 'release/pulse-release-manifest.json')).packages.map(p => [p.name, require(path.join(root, p.dir, 'package.json')).version])) }));
  require('../stab03/fixture.cjs').write(project, { ...keys.publicKey.export({ format: 'jwk' }), kid: 'fixture' });
  const file = path.join(project, 'app.ts');
  const routes = Array.from({ length: 16 }, (_, n) => `app.get('/api/cycle/${n}',async ctx=>{const result=await ctx.kv<{value:string}>('fixed').insertIfAbsent('slot-${n}',{value:'bounded'});if(result.status!=='stored')return ctx.text(result.status,{status:503});const read=await ctx.kv<{value:string}>('fixed').getVersioned('slot-${n}');if(read.status!=='found'||read.value.value!=='bounded')return ctx.text('wrong',{status:500});const deleted=await ctx.kv('fixed').delete('slot-${n}');return ctx.text(deleted.status);});`).join('\n');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('app.error(', routes + '\napp.error('));
  fs.writeFileSync(path.join(project, '.pulse/config.ts'), `import {defineConfig} from '@pulse-compute/pulse';export default defineConfig((_scope)=>({pulse:{entry:'app.ts',schema:'schemas.ts',strict:false,crypto:['HS256','RS256']},local:{host:'node',target:'native',outDir:'dist'}}));`);
  const log = execFileSync(process.execPath, [path.join(root, 'wasm/packages/cli/bin/pulse.js'), 'build', '--profile', 'local', '--json'], { cwd: project, encoding: 'utf8', timeout: 90000, maxBuffer: 8*1024*1024 });
  fs.writeFileSync(path.join(output, 'build.json'), log); assert.equal(JSON.parse(log).status, 'built');
  const manifest = JSON.parse(fs.readFileSync(path.join(project, 'dist/pulse-build.json')));
  report.build = { manifestSha256: hash(fs.readFileSync(path.join(project, 'dist/pulse-build.json'))), wasmSha256: manifest.portable.wasm.sha256, wasmBytes: manifest.portable.wasm.bytes, applicationSha256: hash(fs.readFileSync(file)) }; save();
};
