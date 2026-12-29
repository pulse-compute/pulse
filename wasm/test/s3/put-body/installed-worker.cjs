'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const cwd = process.cwd();
const installed = createRequire(path.join(cwd, 'package.json'));
const { acceptanceToolchain } = require('../acceptance-toolchain.cjs');
const { wireCases } = require('./wire-cases.cjs');
const { abiCases, deadlineCases } = require('./abi-cases.cjs');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function main() {
  const portable = process.argv[2] === '--abi-and-node';
  const engine = portable ? undefined : fs.realpathSync(process.argv[2]);
  const receipt = { node: process.version, builds: {}, cases: [] };
  const save = () =>
    fs.writeFileSync(path.join(cwd, 'public-upload-results.json'), JSON.stringify(receipt, null, 2) + '\n');
  const bindings = structuredClone(require('../o1/bindings.json'));
  const config = { pulse: { entry: 'src/index.ts', strict: false, crypto: ['SHA-256', 'HMAC-SHA256'] } };
  const cap = 65537;
  for (const host of ['node', 'fastly']) {
    Object.assign(bindings[host].bindings.s3.objects, { maxUploadBytes: cap, timeoutMs: 1200 });
    for (const target of ['native', 'javascript']) {
      config[host + target] = {
        host,
        target,
        [host]: {
          ...bindings[host],
          ...(host === 'fastly' && target === 'javascript' ? {} : { maxDurationMs: 5000 })
        }
      };
    }
  }
  for (const dir of ['src', '.pulse']) fs.mkdirSync(path.join(cwd, dir), { recursive: true });
  const entry = path.join(cwd, 'src/index.ts');
  const source = fs.readFileSync(path.join(__dirname, 'consumer.ts'), 'utf8');
  fs.writeFileSync(entry, source);
  fs.writeFileSync(
    path.join(cwd, '.pulse/config.ts'),
    "import {defineConfig} from '@pulse-compute/pulse'; export default defineConfig(_=>(" +
      JSON.stringify(config) +
      '));'
  );
  const ts = installed('typescript');
  const types = path.join(cwd, 'upload-types.ts');
  fs.copyFileSync(path.join(__dirname, 'installed-types.ts'), types);
  const program = ts.createProgram([types], {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext
  });
  assert.deepEqual(
    ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' ')),
    []
  );
  receipt.typeCheck = { typescript: ts.version };
  const tc = acceptanceToolchain(cwd);
  const project = (profile) => tc.resolveProject({ cwd, profile });
  const secrets = {
    AUTHORIZE: 'allowed',
    S3_ACCESS_KEY_ID: 'fixture-id',
    S3_SECRET_ACCESS_KEY: 'fixture-secret'
  };
  const inspect = tc.inspectProject(project('fastlyjavascript')).provider.targetSupport.project;
  assert.equal(inspect.status, 'blocked');
  receipt.fastlyJavascript = inspect.status;
  const record = (row) => {
    receipt.cases.push(row);
    save();
  };
  const cli = installed('@pulse-compute/provider-fastly/testing/fastly-cli');
  try {
    for (const profile of ['nodejavascript', 'nodenative', 'fastlynative']) {
      const built = tc.buildProject(project(profile));
      assert.equal(built.status, 'built');
      const report = fs.readFileSync(path.join(built.outDir, 'pulse-build.json'));
      receipt.builds[profile] = { buildSha256: hash(report) };
      if (profile === 'nodenative') {
        const artifact = JSON.parse(report).portable.wasm;
        const digest = hash(fs.readFileSync(path.join(built.outDir, artifact.file)));
        assert.equal(digest, artifact.sha256);
        receipt.builds[profile].wasmSha256 = digest;
      }
      if (profile === 'nodejavascript')
        receipt.builds[profile].planHash = JSON.parse(report).application.planHash;
      const fastly = profile === 'fastlynative';
      if (!fastly) {
        const p = project(profile);
        const js = profile === 'nodejavascript' && tc.prepareJavascriptApplication(p).loaded.application;
        const compiled = !js && tc.compileNativeProjectInMemory(p);
        const native =
          compiled &&
          tc.driver.prepareNativeExecution({
            nativeArtifact: compiled.native,
            applicationPlan: compiled.plan
          });
        const adapter = installed(
          '@pulse-compute/provider-node/runtime/canonical-api-runtime'
        ).createNodeProviderAdapter();
        await require('./node-input-cases.cjs').nodeInputCases({
          profile,
          cap,
          record,
          execute: async (body, length, signal) => {
            const request = {
              method: 'POST',
              body,
              duplex: 'half',
              headers: [
                ['content-length', String(length)],
                ['x-object-key', 'input']
              ]
            };
            const options = {
              signal,
              maxDurationMs: 5000,
              liveFetch: true,
              secrets,
              s3: bindings.node.bindings.s3
            };
            if (js)
              return (
                await tc.executeNodeJavascriptApplication(
                  js,
                  new Request('https://app.example/', request),
                  options
                )
              ).json();
            const result = await native({
              ...options,
              request: { ...request, path: '/' },
              providerAdapter: adapter
            });
            return JSON.parse(result.response.body);
          }
        });
      }
      let wasmFile;
      if (fastly) {
        wasmFile = path.join(built.outDir, 'bin/main.wasm');
        const wasm = fs.readFileSync(wasmFile);
        receipt.builds[profile].wasmSha256 = hash(wasm);
        deadlineCases(tc, wasm, secrets, config[profile].fastly, record);
        await abiCases(tc, wasm, secrets, cap, record);
        if (portable) continue;
      }
      await wireCases({
        profile,
        cap,
        binding: bindings.node.bindings.s3,
        secrets,
        record,
        start: async (origin) => {
          if (fastly) {
            const manifestFile = path.join(built.outDir, 'fastly.toml');
            fs.writeFileSync(
              manifestFile,
              cli.renderFastlyLocalConfig({
                name: 'public-upload',
                backends: {
                  object_origin: { url: origin, overrideHost: 'objects.example.invalid', useSni: false }
                },
                secretStores: { app_secrets: secrets }
              })
            );
            const launcher = cli.inspectFastlyComputeLauncher({
              viceroyBinary: engine,
              launcherKind: 'viceroy-direct',
              required: true
            });
            receipt.viceroy = {
              version: launcher.viceroyInspection.version,
              sha256: hash(fs.readFileSync(engine))
            };
            return cli.startFastlyComputeServe({
              launcher,
              packageRoot: built.outDir,
              wasmFile,
              manifestFile
            });
          }
          const server = installed('@pulse-compute/provider-node/server').createNodeLauncher({
            target: config[profile].target,
            buildDir: built.outDir,
            s3: bindings.node.bindings.s3,
            secrets,
            networkFetch: true,
            port: 0
          });
          const { address } = await server.start();
          return { baseUrl: 'http://127.0.0.1:' + address.port, stop: () => server.close() };
        }
      });
    }
    fs.writeFileSync(
      entry,
      source
        .replace('const result = await', 'const marker = ctx.req.body(); const result = await')
        .replace('key, ctx.req.body()', 'key, marker')
    );
    for (const profile of ['nodejavascript', 'nodenative', 'fastlynative'])
      assert.throws(() => tc.buildProject(project(profile)));
    receipt.aliasRefused = true;
    const repo = path.resolve(__dirname, '../../../..');
    const fixtureDir = path.join(repo, 'packages/provider-fastly/src/testing') + path.sep;
    for (const file of Object.keys(require.cache)) {
      if (file.startsWith(repo + '/packages/') || file.startsWith(repo + '/wasm/packages/')) {
        assert(file.startsWith(fixtureDir), 'Workspace product module loaded: ' + file);
      }
    }
    receipt.status = 'passed';
  } catch (err) {
    receipt.status = 'failed';
    receipt.error = err.stack;
    throw err;
  } finally {
    save();
  }
}
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
