#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const { EXAMPLES, compileExample } = require('../support/canonical-projects.cjs');
const { buildCanonicalNativePlan } = require('../../packages/compiler/src/canonical-native-plan.js');
const platform = require('../../../packages/provider-fastly/src/build/native-platform-capabilities.js');
const mock = require('../../../packages/provider-fastly/src/testing/native-platform-capabilities-host.js');

function planForExample(name) {
  return buildCanonicalNativePlan(compileExample(EXAMPLES[name]).compiled);
}

function headerValues(headers, name) {
  const target = String(name).toLowerCase();
  return headers.filter(([headerName]) => String(headerName).toLowerCase() === target).map(([, value]) => value);
}

function assertNativePlatformModule(name, compiled, expectedModules, forbiddenModules = [], options = {}) {
  assert.equal(compiled.version, platform.FASTLY_NATIVE_PLATFORM_CAPABILITIES_VERSION, `${name} target version`);
  assert.equal(compiled.manifest.planHash, compiled.plan.planHash, `${name} plan hash binding`);
  assert.equal(compiled.manifest.policy.nativeFastly, true, `${name} native Fastly policy`);
  assert.equal(compiled.manifest.policy.platformCapabilities, options.platformCapabilities !== false, `${name} platform capability policy`);
  assert.equal(compiled.manifest.policy.javascriptRuntime, false, `${name} no JavaScript runtime`);
  assert.equal(compiled.manifest.policy.jsComputeRuntime, false, `${name} no js-compute-runtime`);
  const fetchClock = compiled.plan.effects.some(effect => effect.kind === 'fetch');
  const transportLog = compiled.plan.effects.some(effect => ['fetch', 'grip.publish', 'grip.broadcast'].includes(effect.kind));
  const wasiNames = [...(fetchClock ? ['clock_time_get'] : []), ...(transportLog ? ['fd_write'] : [])];
  assert.equal(compiled.manifest.policy.wasi, wasiNames.length ? wasiNames.join(', ') + ' only' : false, `${name} bounded WASI policy`);
  assert.equal(compiled.inspection.valid, true, `${name} valid Wasm`);
  assert.equal(compiled.inspection.magic, '0061736d01000000', `${name} Wasm magic`);
  assert.ok(compiled.wasm.length > 1024 && compiled.wasm.length < platform.FASTLY_NATIVE_PLATFORM_CAPABILITIES_MAX_WASM_BYTES, `${name} compact native Wasm`);
  assert.equal(compiled.inspection.imports.some((entry) => entry.module === 'env' || /pulse_host|js[_-]?compute/i.test(`${entry.module}:${entry.name}`)), false, `${name} excludes env.abort, the portable host, and JavaScript runtime imports`);
  assert.deepEqual(compiled.inspection.imports.filter(entry => /wasi/i.test(entry.module)).map(entry => `${entry.module}:${entry.name}`),
    wasiNames.map(name => 'wasi_snapshot_preview1:' + name), `${name} imports only the required deadline clock and failure sink`);
  for (const moduleName of expectedModules) assert.ok(compiled.inspection.importModules.includes(moduleName), `${name} imports ${moduleName}`);
  for (const moduleName of forbiddenModules) assert.equal(compiled.inspection.importModules.includes(moduleName), false, `${name} excludes unrelated ${moduleName} imports`);
  const exportNames = new Set(compiled.inspection.exports.map((entry) => entry.name));
  for (const exportName of ['_start', 'memory', 'pulse_start', 'pulse_resume', 'pulse_set_effect_result', 'pulse_result_handle', 'pulse_fastly_last_error', 'pulse_fastly_error_stage', 'pulse_fastly_error_effect']) {
    assert.ok(exportNames.has(exportName), `${name} exports ${exportName}`);
  }
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-fastly-platform-capabilities-'));
try {
  require('./assert-fastly-execution-metadata.cjs').main();
  require('./assert-fastly-client-geo.cjs').main();
  require('./assert-fastly-device.cjs').main();
  require('./assert-fastly-decoded-body-backing.cjs').main();
  require('./assert-fastly-fetch-accounting.cjs').main();
  require('./assert-fastly-fetch-json-accounting.cjs').main();
  require('./assert-fastly-terminal-errors.cjs').main();
  require('./assert-fastly-native-config-effect-sharing.cjs').main();
  require('./assert-fastly-request-budget.cjs');
  require('./assert-fastly-request-timeout-diagnostics.cjs').main();
  require('./assert-fastly-request-timeout-matrix.cjs').main();
  require('./assert-fastly-string-assembly.cjs').main();
  require('./assert-fastly-bounded-concatenation.cjs').main();
  require('./assert-fastly-schema-allocation.cjs').main();
  require('./assert-fastly-scalar-sharing.cjs').main();
  require('./assert-fastly-structural-sharing.cjs').main();
  require('./assert-fastly-schema-materialization.cjs').main();
  require('./assert-fastly-schema-encode-text.cjs').main();
  require('./assert-fastly-json-parser.cjs').main();
  require('./assert-fastly-native-value-parity.cjs').main('platform');
  require('./assert-fastly-fetch-headers.cjs').main('platform');
  const zeroEffectPlan = planForExample('hello');
  assert.equal(zeroEffectPlan.effects.length, 0, 'hello plan must exercise the zero-effect provider path');
  const zeroEffectCompiled = platform.compileFastlyNativePlatformCapabilitiesPlan(zeroEffectPlan, { cwd: repoRoot, bindings: {}, requirePlatformCapability: false, canonicalBuild: true });
  assertNativePlatformModule('zero-effect-http', zeroEffectCompiled, ['fastly_abi', 'fastly_http_req', 'fastly_http_resp', 'fastly_http_body'], ['fastly_config_store', 'fastly_secret_store', 'fastly_kv_store'], { platformCapabilities: false });
  const assetFamily = [
    '__pulse_fastly_assets_payload', '__pulse_fastly_assets_begin',
    '__pulse_fastly_asset_content_type', '__pulse_fastly_asset_text', '__pulse_fastly_wait_assets'
  ];
  for (const name of assetFamily) assert.doesNotMatch(zeroEffectCompiled.source, new RegExp(`^function ${name}\\(`, 'm'));
  assert.equal(platform.generateFastlyNativePlatformCapabilitiesAssemblyScript(zeroEffectPlan,
    { bindings: {}, requirePlatformCapability: false, canonicalBuild: true }).source, zeroEffectCompiled.source,
    'source-only and compiled zero-effect entries select the same support');

  const assetRoot = path.join(repoRoot, 'wasm/test/fixtures/projects/package-root');
  const { resolveProject } = require('../../packages/cli/src/project-config.js');
  const { compileProject } = require('../../packages/cli/src/project-execution.js');
  const assetPlan = buildCanonicalNativePlan(compileProject(resolveProject({ cwd: assetRoot, env: { PULSE_PROFILE: 'native' } })));
  assert.deepEqual(assetPlan.effects.map(effect => effect.kind), ['assets.lookup', 'assets.lookup', 'assets.lookup']);
  const assetOptions = { canonicalBuild: true, bindings: { kv: { public: 'public_assets' } } };
  const assetSource = platform.generateFastlyNativePlatformCapabilitiesAssemblyScript(assetPlan, assetOptions).source;
  const assetCompiled = platform.compileFastlyNativePlatformCapabilitiesPlan(assetPlan, { ...assetOptions, emitWat: false });
  assert.equal(assetSource, assetCompiled.source, 'source-only and compiled Assets entries retain the complete support family');
  assertNativePlatformModule('assets', assetCompiled, ['fastly_kv_store', 'fastly_http_body']);
  for (const name of assetFamily) assert.equal([...assetSource.matchAll(new RegExp(`^function ${name}\\(`, 'gm'))].length, 1);
  for (const [route, body, calls] of [
    ['/asset', 'console.log(1)', ['open', 'lookup', 'lookup_wait_v2']],
    ['/parallel', 'first', ['open', 'lookup', 'open', 'lookup', 'lookup_wait_v2', 'lookup_wait_v2']]
  ]) {
    const observed = mock.executeFastlyNativePlatformCapabilities(assetCompiled, {
      request: { method: 'GET', path: route },
      kvStores: { public_assets: { '/app.js': 'console.log(1)', '/first.js': 'first', '/second.js': 'second' } }
    });
    assert.equal(observed.response.status, 200);
    assert.equal(observed.response.body, body);
    assert.equal(observed.trace.filter(entry => entry.module === 'fastly_http_body' && entry.name === 'close').length, route === '/parallel' ? 2 : 1, 'every acquired asset body closes');
    assert.deepEqual(observed.trace.filter(entry => entry.module === 'fastly_kv_store').map(entry => entry.name), calls);
  }
  assert.doesNotMatch(zeroEffectCompiled.source, /^\s*else __pulse_fastly_fail\(PULSE_ERROR_UNSUPPORTED/m, 'zero-effect dispatch must not emit a dangling else');
  // A custom section changes module size without changing executable behavior.
  // Exercise the former ceiling, the inclusive new boundary, and rejection.
  const leb = (value) => {
    const bytes = [];
    do { const next = value >>> 7; bytes.push((value & 127) | (next ? 128 : 0)); value = next; } while (value);
    return Buffer.from(bytes);
  };
  const paddedTo = (size) => {
    let payloadBytes = size - zeroEffectCompiled.wasm.length - 5;
    while (zeroEffectCompiled.wasm.length + 1 + leb(payloadBytes).length + payloadBytes !== size) {
      payloadBytes = size - zeroEffectCompiled.wasm.length - 1 - leb(payloadBytes).length;
    }
    return Buffer.concat([zeroEffectCompiled.wasm, Buffer.from([0]), leb(payloadBytes), Buffer.alloc(payloadBytes)]);
  };
  assert.equal(platform.FASTLY_NATIVE_PLATFORM_CAPABILITIES_MAX_WASM_BYTES, 4 * 1024 * 1024);
  for (const bytes of [1024 * 1024 + 1, 4 * 1024 * 1024]) {
    const inspected = platform.inspectFastlyNativePlatformCapabilitiesWasm(paddedTo(bytes));
    assert.equal(inspected.bytes, bytes);
    assert.deepEqual(inspected.imports, zeroEffectCompiled.inspection.imports);
    assert.deepEqual(inspected.exports, zeroEffectCompiled.inspection.exports);
  }
  assert.throws(() => platform.inspectFastlyNativePlatformCapabilitiesWasm(paddedTo(4 * 1024 * 1024 + 1)),
    (error) => error.code === 'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_WASM_TOO_LARGE'
      && error.detail.bytes === 4 * 1024 * 1024 + 1 && error.detail.maxBytes === 4 * 1024 * 1024);
  assert.throws(() => platform.inspectFastlyNativePlatformCapabilitiesWasm(Buffer.from('invalid')),
    (error) => error.code === 'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_WASM_INVALID');
  assert.equal(platform.inspectFastlyNativePlatformCapabilitiesWasm(paddedTo(4 * 1024 * 1024 + 1), {maxWasmBytes:8 * 1024 * 1024}).valid, true);
  const actualBytes = zeroEffectCompiled.wasm.length;
  assert.equal(platform.inspectFastlyNativePlatformCapabilitiesWasm(zeroEffectCompiled.wasm, {maxWasmBytes:actualBytes}).valid, true);
  assert.throws(() => platform.inspectFastlyNativePlatformCapabilitiesWasm(zeroEffectCompiled.wasm, {maxWasmBytes:actualBytes-1}),
    error => error.code === 'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_WASM_TOO_LARGE' && error.detail.maxBytes === actualBytes-1);
  const {inspectFastlyCanonicalTarget,writeFastlyCanonicalTarget} = require('../../../packages/provider-fastly/src/build/canonical-target.js');
  assert.throws(() => inspectFastlyCanonicalTarget({plan:zeroEffectPlan,native:zeroEffectCompiled,providerConfig:{build:{maxWasmBytes:actualBytes-1}}}),
    {code:'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_WASM_TOO_LARGE'});
  assert.equal(inspectFastlyCanonicalTarget({plan:zeroEffectPlan,native:zeroEffectCompiled,providerConfig:{build:{maxWasmBytes:actualBytes}}}).wasm.bytes, actualBytes);
  assert.throws(() => inspectFastlyCanonicalTarget({plan:zeroEffectPlan,providerConfig:{build:{maxWasmBytes:1}}}),
    {code:'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_WASM_TOO_LARGE'});
  const zeroProviderPlan = require('../../../packages/provider-fastly/src/provider-contract.js').createFastlyLoweringPlan(compileExample(EXAMPLES.hello).compiled.metadata, {});
  assert.throws(() => writeFastlyCanonicalTarget({outDir:path.join(tempRoot,'reused-budget'),plan:zeroEffectPlan,providerPlan:zeroProviderPlan,native:zeroEffectCompiled,providerConfig:{build:{maxWasmBytes:actualBytes-1}}}),
    {code:'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_WASM_TOO_LARGE'});
  assert.throws(() => platform.compileFastlyNativePlatformCapabilitiesPlan(zeroEffectPlan, {maxWasmBytes:NaN}),
    {code:'PULSE_FASTLY_MAX_WASM_BYTES_INVALID'});
  const zeroEffectResult = mock.executeFastlyNativePlatformCapabilities(zeroEffectCompiled, {
    request: { method: 'GET', path: '/health' },
    kvStores: {}
  });
  assert.equal(zeroEffectResult.response.status, 200);
  assert.deepEqual(JSON.parse(zeroEffectResult.response.body), { ok: true });

  const configPlan = planForExample('fastlyCapabilities');
  const configBindings = {
    configStore: 'app_config',
    secretStore: 'app_secrets',
    effectBackends: { [configPlan.effects.find((effect) => effect.kind === 'fetch').id]: 'api_backend' },
    kv: { sessions: 'app_sessions' },
    grip: {
      publishEndpoint: 'https://publisher.example.com/publish',
      publishBackend: 'publisher_backend',
      authentication: { scheme: 'bearer', secretRef: 'GRIP_TOKEN' }
    }
  };
  const configFirst = platform.compileFastlyNativePlatformCapabilitiesPlan(configPlan, { cwd: repoRoot, bindings: configBindings });
  const configSecond = platform.compileFastlyNativePlatformCapabilitiesPlan(configPlan, { cwd: os.tmpdir(), bindings: configBindings });
  const configExperimentalFirst = platform.compileFastlyNativePlatformCapabilitiesPlan(configPlan, {
    cwd: repoRoot,
    bindings: configBindings,
    experimentalNativeSize: true
  });
  const configExperimentalSecond = platform.compileFastlyNativePlatformCapabilitiesPlan(configPlan, {
    cwd: os.tmpdir(),
    bindings: configBindings,
    experimentalNativeSize: true
  });
  const configBounded = platform.compileFastlyNativePlatformCapabilitiesPlan(configPlan, {
    cwd: repoRoot,
    bindings: configBindings,
    nativeOptimization: 'experimental-native-bounded-size'
  });
  assertNativePlatformModule('fastly-capabilities', configFirst, ['fastly_config_store', 'fastly_secret_store', 'fastly_http_req', 'fastly_kv_store']);
  assert.doesNotMatch(configFirst.source, /function __pulse_fastly_resolve_config_get\(/,
    'a single config site keeps the original direct handoff');
  for (const name of assetFamily) assert.doesNotMatch(configFirst.source, new RegExp(`^function ${name}\\(`, 'm'));
  assertNativePlatformModule('fastly-capabilities-experimental-size', configExperimentalFirst, ['fastly_config_store', 'fastly_secret_store', 'fastly_http_req', 'fastly_kv_store']);
  assert.deepEqual(configFirst.wasm, configSecond.wasm, 'config/secret module must be byte deterministic across cwd');
  assert.equal(configFirst.source, configSecond.source, 'config/secret AssemblyScript must be deterministic across cwd');
  assert.equal(configFirst.wat, configSecond.wat, 'config/secret WAT must be deterministic across cwd');
  assert.deepEqual(configFirst.manifest, configSecond.manifest, 'config/secret manifest must be deterministic across cwd');
  assert.deepEqual(configExperimentalFirst.wasm, configExperimentalSecond.wasm, 'experimental size module must be byte deterministic across cwd');
  const configShrink0 = platform.compileFastlyNativePlatformCapabilitiesPlan(configPlan, { cwd: repoRoot, bindings: configBindings, nativeOptimization: 'native-shrink0' });
  assert.equal(configShrink0.manifest.optimization.assemblyScript.shrinkLevel, 0);
  assert.equal(configShrink0.manifest.optimization.assemblyScript.converge, false);
  assert.ok(configExperimentalFirst.wasm.length < configShrink0.wasm.length, 'experimental size optimization is compared against shrink0');
  assert.deepEqual(configExperimentalFirst.inspection.imports, configFirst.inspection.imports, 'experimental size optimization must preserve the Fastly host import surface');
  assert.deepEqual(configExperimentalFirst.inspection.exports, configFirst.inspection.exports, 'experimental size optimization must preserve the required export surface');
  assert.deepEqual(configExperimentalFirst.manifest.optimization, platform.FASTLY_NATIVE_SIZE_OPTIMIZATION);
  assertNativePlatformModule('fastly-capabilities-bounded-size', configBounded, ['fastly_config_store', 'fastly_secret_store', 'fastly_http_req', 'fastly_kv_store']);
  assert.deepEqual(configBounded.inspection.imports, configFirst.inspection.imports);
  assert.deepEqual(configBounded.inspection.exports, configFirst.inspection.exports);
  assert.equal(configBounded.manifest.optimization.mode, 'experimental-native-bounded-size');
  assert.equal(configBounded.manifest.optimization.assemblyScript.converge, false);
  assert.equal(configFirst.manifest.optimization.mode, 'native-bounded-size');
  assert.equal(configFirst.manifest.optimization.experimental, false);
  assert.deepEqual(configFirst.wasm, configBounded.wasm, 'bounded compatibility and ordinary default use identical optimizer settings');

  const secretValue = 'platform-capability-secret';
  let result = mock.executeFastlyNativePlatformCapabilities(configFirst, {
    request: { method: 'GET', path: '/users/7' },
    configStore: 'app_config',
    config: { API_BASE: 'https://api.example.com' },
    secretStore: 'app_secrets',
    secrets: { API_TOKEN: secretValue },
    kvStores: {},
    fixtures: {
      'api_backend GET https://api.example.com/users/7': {
        status: 200,
        headers: { 'content-type': 'application/json' },
        json: { id: 7, name: 'Ada' }
      }
    }
  });
  assert.equal(result.response.status, 200);
  assert.deepEqual(JSON.parse(result.response.body), { user: { id: 7, name: 'Ada' } });
  assert.ok(result.trace.some((entry) => entry.module === 'fastly_config_store' && entry.name === 'get' && entry.key === 'API_BASE'));
  assert.ok(result.trace.some((entry) => entry.module === 'fastly_secret_store' && entry.name === 'plaintext' && entry.value === '[REDACTED]'));
  assert.equal(JSON.stringify(result.trace).includes(secretValue), false, 'secret plaintext must never appear in native proof traces');
  const authorization = result.trace.find((entry) => entry.module === 'fastly_http_req' && entry.name === 'header_append' && entry.header[0] === 'authorization');
  assert.deepEqual(authorization.header, ['authorization', '[REDACTED]'], 'sensitive outbound headers must be trace-redacted');

  const experimentalResult = mock.executeFastlyNativePlatformCapabilities(configExperimentalFirst, {
    request: { method: 'GET', path: '/users/7' },
    configStore: 'app_config',
    config: { API_BASE: 'https://api.example.com' },
    secretStore: 'app_secrets',
    secrets: { API_TOKEN: secretValue },
    kvStores: {},
    fixtures: {
      'api_backend GET https://api.example.com/users/7': {
        status: 200,
        headers: { 'content-type': 'application/json' },
        json: { id: 7, name: 'Ada' }
      }
    }
  });
  assert.equal(experimentalResult.response.status, result.response.status);
  assert.equal(experimentalResult.response.body, result.response.body, 'experimental size optimization must preserve representative response semantics');

  const zeroCapabilityHandles = mock.executeFastlyNativePlatformCapabilities(configFirst, {
    request: { method: 'GET', path: '/users/7' },
    handleStarts: { request: 0, body: 0, response: 0, pending: 0, configStore: 0, secretStore: 0, secret: 0 },
    configStore: 'app_config',
    config: { API_BASE: 'https://api.example.com' },
    secretStore: 'app_secrets',
    secrets: { API_TOKEN: secretValue },
    kvStores: {},
    fixtures: {
      'api_backend GET https://api.example.com/users/7': {
        status: 200,
        headers: { 'content-type': 'application/json' },
        json: { id: 7, name: 'Ada' }
      }
    }
  });
  assert.equal(zeroCapabilityHandles.response.status, 200, 'zero-valued Fastly request, body, response, pending, config, and secret handles must be valid');
  assert.ok(zeroCapabilityHandles.trace.some((entry) => entry.name === 'open' && entry.module === 'fastly_config_store' && entry.handle === 0) || zeroCapabilityHandles.trace.some((entry) => entry.name === 'get' && entry.module === 'fastly_config_store' && entry.handle === 0));
  assert.ok(zeroCapabilityHandles.trace.some((entry) => entry.name === 'send_async' && entry.pendingHandle === 0));

  const kvPlan = configPlan;
  const kvCompiled = configFirst;
  result = mock.executeFastlyNativePlatformCapabilities(kvCompiled, {
    request: { method: 'GET', path: '/session' },
    kvStores: { app_sessions: { 'session:123': { id: 123, name: 'Ada' } } }
  });
  assert.equal(result.response.status, 200);
  assert.deepEqual(JSON.parse(result.response.body), { session: { id: 123, name: 'Ada' } });
  assert.deepEqual(result.stores.kv.app_sessions['session:last'], { id: 123, name: 'Ada' }, 'KV put must persist the canonical Pulse envelope value');
  assert.deepEqual(result.trace.filter((entry) => entry.module === 'fastly_kv_store').map((entry) => entry.name), [
    'open', 'lookup', 'lookup_wait_v2', 'open', 'insert', 'insert_wait'
  ]);

  const zeroKvHandles = mock.executeFastlyNativePlatformCapabilities(kvCompiled, {
    request: { method: 'GET', path: '/session' },
    handleStarts: { body: 0, response: 0, kvStore: 0, kvLookup: 0, kvInsert: 0 },
    kvStores: { app_sessions: { 'session:123': { id: 123, name: 'Ada' } } }
  });
  assert.equal(zeroKvHandles.response.status, 200, 'zero-valued Fastly KV store and pending handles must be valid');
  assert.ok(zeroKvHandles.trace.some((entry) => entry.name === 'lookup' && entry.pendingHandle === 0));
  assert.ok(zeroKvHandles.trace.some((entry) => entry.name === 'insert' && entry.pendingHandle === 0));

  result = mock.executeFastlyNativePlatformCapabilities(kvCompiled, {
    request: { method: 'GET', path: '/session' },
    kvStores: { app_sessions: {} }
  });
  assert.equal(result.response.status, 404);
  assert.deepEqual(JSON.parse(result.response.body), { error: 'not_found' });
  assert.equal(result.trace.some((entry) => entry.name === 'insert'), false, 'KV miss branch must not perform the later put');

  const gripPlan = configPlan;
  const gripCompiled = configFirst;

  result = mock.executeFastlyNativePlatformCapabilities(gripCompiled, {
    request: { method: 'POST', path: '/publish' },
    secretStore: 'app_secrets',
    secrets: { GRIP_TOKEN: 'grip-token' },
    kvStores: {},
    fixtures: {
      'publisher_backend POST https://publisher.example.com/publish': {
        status: 204,
        headers: [['x-publisher', 'accepted']],
        body: 'publisher-specific-body-must-not-leak'
      }
    }
  });
  assert.equal(result.response.status, 202);
  assert.deepEqual(JSON.parse(result.response.body), { accepted: true });
  assert.equal(result.response.origin, false, "GRIP broadcast must return Pulse's canonical structured receipt, not the publisher response handles");
  assert.match(headerValues(result.response.headers, 'content-type')[0], /^application\/json(?:;|$)/i);
  assert.equal(headerValues(result.response.headers, 'x-publisher').length, 0, 'publisher-specific headers must not leak into the canonical receipt');
  assert.equal(result.outboundRequests.length, 1, 'GRIP publish must expose one sanitized outbound request proof');
  const outboundPublish = result.outboundRequests[0];
  assert.equal(outboundPublish.backend, 'publisher_backend');
  assert.equal(outboundPublish.method, 'POST');
  assert.equal(outboundPublish.url, 'https://publisher.example.com/publish');
  assert.deepEqual(Object.fromEntries(outboundPublish.headers), {
    'content-type': 'application/json; charset=utf-8',
    accept: 'application/json',
    authorization: '[REDACTED]'
  });
  assert.deepEqual(JSON.parse(outboundPublish.body), {
    channel: 'events:demo',
    event: 'pulse.message',
    id: 'message-1',
    data: { message: 'hello from Pulse' }
  });
  const publish = result.trace.find((entry) => entry.name === 'send_async');
  assert.equal(publish.backend, 'publisher_backend');
  assert.equal(publish.method, 'POST');
  assert.equal(publish.url, 'https://publisher.example.com/publish');
  assert.ok(publish.bodyBytes > 0);

  assert.throws(
    () => mock.executeFastlyNativePlatformCapabilities(gripCompiled, {
      request: { method: 'POST', path: '/publish' },
      secretStore: 'app_secrets',
      secrets: { GRIP_TOKEN: 'grip-token' },
      kvStores: {},
      fixtures: {
        'publisher_backend POST https://publisher.example.com/publish': {
          status: 503,
          headers: { 'content-type': 'text/plain' },
          body: 'publisher unavailable'
        }
      }
    }),
    (error) => error
      && error.code === 'PULSE_FASTLY_NATIVE_PLATFORM_CAPABILITIES_MOCK_EXECUTION_FAILED'
      && error.detail.lastError === 1006
      && error.detail.errorStage === 144,
    'non-2xx publisher responses must fail the GRIP broadcast effect rather than becoming downstream responses'
  );

  const writtenRoot = path.join(tempRoot, 'written');
  const written = platform.writeFastlyNativePlatformCapabilitiesModule(gripCompiled, writtenRoot);
  for (const file of [written.sourceFile, written.wasmFile, written.planFile, written.manifestFile]) assert.equal(fs.existsSync(file), true, `${path.basename(file)} must be written`);
  assert.deepEqual(fs.readFileSync(written.wasmFile), gripCompiled.wasm);
  assert.equal(written.watFile, null);
  assert.deepEqual(configFirst.manifest.wat, { emitted: false, bytes: 0, sha256: null });
  const withText = platform.compileFastlyNativePlatformCapabilitiesPlan(configPlan, { cwd: repoRoot, bindings: configBindings, emitWat: true });
  assert.deepEqual(withText.wasm, configFirst.wasm, 'WAT must not change Fastly Wasm bytes');
  assert.equal(withText.manifest.wat.emitted, true);
  assert.ok(withText.wat.startsWith('(module'));
  const textWritten = platform.writeFastlyNativePlatformCapabilitiesModule(withText, writtenRoot);
  assert.equal(fs.readFileSync(textWritten.watFile, 'utf8'), withText.wat);
  platform.writeFastlyNativePlatformCapabilitiesModule(gripCompiled, writtenRoot);
  assert.equal(fs.existsSync(textWritten.watFile), false);
  fs.writeFileSync(textWritten.watFile, 'stale diagnostic');
  const direct = platform.compileFastlyNativePlatformCapabilitiesPlan(configPlan, { cwd: repoRoot, bindings: configBindings, outDir: writtenRoot });
  assert.equal(direct.output.watFile, null);
  assert.equal(fs.existsSync(textWritten.watFile), false, 'AssemblyScript must not emit default Fastly WAT');
  assert.deepEqual(direct.wasm, withText.wasm);

  assert.throws(
    () => platform.compileFastlyNativePlatformCapabilitiesPlan(configPlan, { cwd: repoRoot, bindings: { secretStore: 'app_secrets', effectBackends: configBindings.effectBackends } }),
    (error) => error && error.code === 'PULSE_FASTLY_NATIVE_CONFIG_STORE_MISSING',
    'config effects require an explicit physical Config Store binding'
  );
  assert.throws(
    () => platform.compileFastlyNativePlatformCapabilitiesPlan(kvPlan, { cwd: repoRoot, bindings: { ...configBindings, kv: {} } }),
    (error) => error && error.code === 'PULSE_FASTLY_NATIVE_KV_STORE_MISSING',
    'KV effects require an explicit logical-to-physical store binding'
  );
  assert.throws(
    () => platform.compileFastlyNativePlatformCapabilitiesPlan(gripPlan, { cwd: repoRoot, bindings: { ...configBindings, grip: {} } }),
    (error) => error && error.code === 'PULSE_FASTLY_NATIVE_GRIP_PUBLISH_URL_MISSING',
    'native platform capability requires an explicit GRIP broadcast endpoint'
  );

  const proof = {
    version: platform.FASTLY_NATIVE_PLATFORM_CAPABILITIES_VERSION,
    plans: [
      { name: 'fastly-capabilities', planHash: configPlan.planHash, bytes: configFirst.wasm.length, sha256: configFirst.inspection.sha256 }
    ],
    assertions: {
      directFastlyImports: true,
      configStore: true,
      secretStore: true,
      secretTraceRedaction: true,
      kvGetPutAndMiss: true,
      pulseKvEnvelope: true,
      gripBroadcast: true,
      gripAuthenticationRedaction: true,
      structuredPublishReceipt: true,
      outboundRequestEvidence: true,
      nonSuccessPublisherRejected: true,
      deterministic: true,
      zeroValuedOpaqueHandles: true,
      javascriptRuntime: false,
      realFastlyExecution: false
    }
  };
  const proofFlag = process.argv.indexOf('--proof-file');
  if (proofFlag >= 0) {
    const proofValue = process.argv[proofFlag + 1];
    assert.ok(proofValue && !proofValue.startsWith('--'), '--proof-file requires a path');
    const proofFile = path.resolve(proofValue);
    fs.mkdirSync(path.dirname(proofFile), { recursive: true });
    fs.writeFileSync(proofFile, `${JSON.stringify(proof, null, 2)}\n`, 'utf8');
  }
  console.log(JSON.stringify(proof, null, 2));
  console.log('ok - the consolidated Fastly capability example realizes native Config Store, Secret Store, KV Store, and authenticated GRIP broadcast without a JavaScript runtime');
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

require('./assert-fastly-transport-recovery.cjs').main()
  .then(() => require('./assert-fastly-fetch-deadlines.cjs').main())
  .then(() => require('./assert-fastly-named-logging.cjs').main())
  .then(() => require('./assert-fastly-send-error-detail.cjs').main())
  .then(() => require('./assert-fastly-transport-details.cjs').main())
  .catch(error => { console.error(error); process.exitCode = 1; });
