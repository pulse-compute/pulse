'use strict';

const path = require('node:path');
const { PulseRuntimeContractError: portableForwardingError } = require('@pulse-compute/runtime/host');
const {
  PROVIDER_DRIVER_VERSION,
  PROVIDER_TARGET_RESULT_VERSION,
  PROVIDER_PACKAGING_AUDIT_VERSION,
  defineProviderToolchain,
  defineProviderDriver,
  normalizeProviderTargetResult,
  normalizeProviderJavascriptPackageResult
} = require('@pulse-compute/wasm-contracts/provider/toolchain');
const canonicalProvider = require('@pulse-compute/wasm-contracts/provider/canonical-provider');
const nodeRuntime = require('./runtime/canonical-api-runtime.js');
const { NODE_NATIVE_TARGET_DESCRIPTOR } = require('./native/target.js');
const { NODE_JAVASCRIPT_TARGET_DESCRIPTOR } = require('./javascript/target.js');
const { NODE_JAVASCRIPT_TARGET_SUPPORT_DECLARATION } = require('./javascript/support.js');
const {
  classifyNodeJavascriptCapability,
  classifyNodeJavascriptProviderRequirement
} = require('./javascript/target-support-policy.js');
const nodeJavascriptHost = require('./javascript/runtime-host.js');
const nodeJavascriptLifecycle = require('./javascript/lifecycle.js');
const nodeJavascriptTestRuntime = require('./javascript/test-runtime.js');
const { createNodeEventReferenceAdapter } = require('./events/reference-adapter.js');
const { writeNodeJavascriptSourcePackage } = require('./javascript/source-package.js');
const packageManifest = require('../package.json');

const reportingTargetCapability = Object.freeze({
  supported: true,
  default: 'info',
  levels: Object.freeze(['off', 'error', 'warn', 'info', 'debug'])
});

function genericProviderConfig(value) {
  const input = value && typeof value === 'object' ? value : {};
  const bindings = input.bindings || {};
  if (Object.keys(bindings).some((key) => !['s3', 'packages'].includes(key))) throw new TypeError('Unknown Node binding field.');
  if (bindings.packages && Object.keys(bindings.packages).length && (value.bodyForwarding || value.bodyTransform)) throw new TypeError('Package HTTP snapshots require bounded buffered content.');
  const maxDurationMs = require('@pulse-compute/runtime/host').normalizeRequestDuration(input.maxDurationMs);
  const bodyForwarding = require('./javascript/incoming-body.js').normalizeBodyForwarding(input.bodyForwarding, maxDurationMs);
  const generatedOutput = require('./runtime/generated-output.js').normalizeGeneratedOutput(input.generatedOutput, maxDurationMs);
  const bodyTransform = require('./runtime/body-transform.js').normalizeBodyTransform(input.bodyTransform, { generatedOutput, maxDurationMs, bodyForwarding });
  return Object.freeze({ ...(bodyTransform ? { bodyTransform } : {}), kind: 'node', maxDurationMs, ...(generatedOutput ? { generatedOutput } : {}), ...(bodyForwarding ? { bodyForwarding } : {}), bindings: Object.freeze({ ...(bindings.packages ? { packages: require('./runtime/package-operations.js').normalizePackageBindings(bindings.packages) } : {}), s3: require('./config/s3.js').normalizeNodeS3(bindings.s3) }), local: Object.freeze({}) });
}

function nodeRealization(nativeArtifact) {
  return Object.freeze({
    target: 'node-native-host',
    provider: 'node',
    providerNeutralWasm: true,
    nativeWasm: true,
    compiledWasmPresent: true,
    sourceOnly: false,
    sourceOnlySupported: false,
    javascriptRuntime: false,
    jsComputeRuntime: false,
    wasm: nativeArtifact.manifest.wasm,
    wat: nativeArtifact.manifest.wat,
    importModules: nativeArtifact.manifest.importModules,
    imports: nativeArtifact.manifest.imports,
    exports: nativeArtifact.manifest.exports,
    packageRealizationArtifacts: nativeArtifact.manifest.packageRealizationArtifacts,
    compiler: Object.freeze({
      package: nativeArtifact.manifest.assemblyScript.package,
      version: nativeArtifact.manifest.assemblyScript.version,
      targetCompilerVersion: nativeArtifact.compilerVersion
    }),
    optimization: nativeArtifact.manifest.optimization
  });
}

function targetSupportContext(_compiled, _project, declaration) {
  const gates = declaration.availability && declaration.availability.gates || [];
  return Object.freeze({
    bodyTransform: Boolean(_project?.providerConfig?.bodyTransform),
    generatedOutput: Boolean(_project?.providerConfig?.generatedOutput),
    bodyForwarding: Boolean(_project?.providerConfig?.bodyForwarding),
    bindingsRedaction: gates.some((entry) => entry.id === 'bindings-redaction' && entry.status === 'satisfied'),
    gripRealized: gates.some((entry) => entry.id === 'grip-readiness' && entry.evidence && entry.evidence.status === 'passed')
  });
}

async function executeNodeEventTestCase(invocation = {}) {
  const target = String(invocation.target || '');
  if (!['javascript', 'native'].includes(target)) {
    throw new TypeError(`Node event test execution does not support target ${JSON.stringify(target)}.`);
  }
  const testCase = invocation.testCase || {};
  const options = invocation.options || {};
  const adapter = createNodeEventReferenceAdapter({
    id: `pulse-test-${target}`,
    maxQueueDepth: 1024
  });
  let executionEvidence = null;
  const common = {
    application: options.application,
    config: testCase.config || {},
    secrets: testCase.secrets || {},
    kv: testCase.kv || {},
    grip: testCase.grip || {},
    fetches: testCase.fetches || {},
    eventAdapter: adapter,
    schemaCodecs: options.schemaCodecs,
    reporting: options.reporting,
    maxEffects: options.maxEffects,
    maxBindingNameBytes: options.maxBindingNameBytes,
    maxBindingValueBytes: options.maxBindingValueBytes,
    maxKvNamespaceBytes: options.maxKvNamespaceBytes,
    maxKvKeyBytes: options.maxKvKeyBytes,
    maxKvValueBytes: options.maxKvValueBytes,
    maxKvValueDepth: options.maxKvValueDepth,
    maxKvValueEntries: options.maxKvValueEntries
  };
  const result = target === 'javascript'
    ? await nodeJavascriptHost.executeNodeJavascriptEvent(invocation.application, testCase.event, {
        ...common,
        fetchImplementation: nodeJavascriptHost.createNodeJavascriptFixtureFetch(
          testCase.fetches || {},
          options.networkFetch === true ? globalThis.fetch : undefined
        ),
        onEffectSummary(value) { executionEvidence = value; }
      })
    : await nodeRuntime.executeNodeNativeEvent(invocation.application, testCase.event, {
        ...common,
        onEventExecutionEvidence(value) { executionEvidence = value; }
      });
  return Object.freeze({
    version: 'pulse.provider-event-test-result.v1',
    target,
    result,
    emittedFrames: adapter.acceptedFrames(),
    adapter: adapter.summary(),
    executionEvidence
  });
}

function createDriver() {
  return defineProviderDriver({
    version: PROVIDER_DRIVER_VERSION,
    id: 'node',
    descriptor: nodeRuntime.NODE_PROVIDER_DESCRIPTOR,
    executable: true,
    localExecution: true,
    deployable: true,
    deploymentValidated: false,
    sourcePackage: false,
    compiledWasm: true,
    defaultBuildMode: 'native-provider',
    sourceOnlySupported: false,
    targetSupport: Object.freeze({ javascript: NODE_JAVASCRIPT_TARGET_SUPPORT_DECLARATION }),
    normalizeConfig: genericProviderConfig,
    configReference: Object.freeze({
      sections: [{ id: 'node', title: 'Node provider options', description: 'Provider-owned Node profile configuration.' }],
      fields: [{ section:'node', path:'node.bindings.packages', type:'Readonly<Record<string, PackageRuntimeBinding>>', default:'omitted', scope:'Trusted package Wasm on Node', description:'Explicit package, contractId, artifact, operations, secret reference, keyId, keyVersion, trustDomain and HTTPS origin. Captures exact HTTP bytes up to 65536 body bytes; incompatible with bodyForwarding/bodyTransform. See the package runtime binding contract.' }, { section:'node', path:'node.bodyTransform', type:'boolean', default:'omitted', scope:'Experimental Node UTF-8 transforms', description:'Opt-in finite request text chunks. Requires generatedOutput and maxDurationMs; incompatible with bodyForwarding. Input 65536 bytes, output 262144 bytes, at most 4 times delivered input bytes. Strict UTF-8, one reader/writer, EOF required before output.close().' }, { section:'node', path:'node.generatedOutput', type:'boolean', default:'omitted', scope:'Experimental Node generated output', description:'Opt-in finite UTF-8 output. Requires node.maxDurationMs. Each write is at most 16384 bytes; at most 64 writes and 1048576 bytes total. Use STR-03B for exact-candidate installed qualification.' }, { section:'node', path:'node.bodyForwarding', type:'{ maxBytes: number }', default:'omitted', scope:'Node incoming forwarding', description:'Opt-in single-use incoming POST forwarding. maxBytes is a positive safe integer limiting each transfer direction; requires node.maxDurationMs. Pulse emits chunks up to 16384 bytes and retains at most 65536 bytes per pump. Native uses exact Wasm execution and excludes structured request reads in the same application.' }, { section:'node', path:'node.maxDurationMs', type:'integer', allowed:'1–30000', default:'omitted', scope:'HTTP request execution', description:'One provider-owned monotonic budget shared by request effects and continuations; expiry does not prove rollback of dispatched writes.' }, { section: 'node', path: 'node.bindings.s3', type: 'Readonly<Record<string, S3Binding>>', default: '`{}`', scope: 'Node Native and JavaScript S3',
        description: 'Maps literal logical names to fixed HTTPS endpoint, bucket, region, accessKeyIdSecret, secretAccessKeySecret, optional sessionTokenSecret, maxTextBytes (1–2097152, default 32768), optional maxUploadBytes (1–33554432), optional signedUploadPrefix for delegated PUTs and timeoutMs (1–30000, default 10000).',
        security: 'Only named credential references are configuration. Runtime keys cannot override authority.' }]
    }),
    defaultLocalNetworkFetch: true,
    projectConfigDocument(config) { return (Object.keys(config.bindings.s3).length || Object.keys(config.bindings.packages || {}).length || config.maxDurationMs !== undefined) ? config : undefined; },
    initTemplate() {
      return Object.freeze({ profileFragment: '', dependencies: Object.freeze({}) });
    },
    capturePackageRequest: require('./runtime/package-operations.js').capturePackageRequest,
    executionOptions(config, values) {
      return Object.freeze({
        ...values,
        maxDurationMs: config.maxDurationMs,
        generatedOutput: config.generatedOutput,
        bodyTransform: config.bodyTransform,
        bodyForwarding: config.bodyForwarding,
        s3: config.bindings.s3,
        packageBindings: config.bindings.packages,
        s3FetchImplementation: values.s3FetchImplementation || require('./javascript/fetch-adapter.js').createNodeJavascriptFixtureFetch(
          values.fetches || {}, values.fetchImplementation || (values.liveFetch === true ? globalThis.fetch : undefined),
          { rawResponse: true }
        ),
        providerAdapter: nodeRuntime.createNodeProviderAdapter()
      });
    },
    javascript: Object.freeze({
      kind: 'reference-node',
      localEmulation: false,
      buildTimeLoader: false,
      validateApplication: nodeJavascriptHost.assertNodeJavascriptApplication,
      bindCallables: require('@pulse-compute/runtime/host').bindCallableApplication,
      targetSupportPolicy: Object.freeze({
          providerId: 'node',
          declaration: NODE_JAVASCRIPT_TARGET_SUPPORT_DECLARATION,
          context: targetSupportContext,
          classifyCapability: classifyNodeJavascriptCapability,
          classifyProviderRequirement: classifyNodeJavascriptProviderRequirement
      }),
      writeSourcePackage(invocation) {
        return normalizeProviderJavascriptPackageResult(writeNodeJavascriptSourcePackage({
          plan: invocation.applicationPlan,
          projectRoot: invocation.project.root,
          outDir: invocation.project.outDir,
          schemaBundle: invocation.javascript.schemaBundle,
          binaryResources: invocation.javascript.binaryResources,
          packageArtifacts: invocation.javascript.packageArtifacts
        }), { provider: 'node' });
      },
      describeSourcePackage(sourcePackage) {
        return Object.freeze({
          deploymentCandidate: false,
          downstreamJavascriptRuntimeWasm: false,
          application: Object.freeze({
            entry: path.basename(sourcePackage.paths.entry),
            modules: sourcePackage.manifest.summary.modules
          }),
          files: Object.freeze({})
        });
      },
      executeTestCase(application, testCase, options) {
        return nodeJavascriptTestRuntime.executeNodeJavascriptTestCase(application, testCase, options);
      },
      createServer: nodeJavascriptLifecycle.createNodeJavascriptServer,
      createFixtureFetch: nodeJavascriptHost.createNodeJavascriptFixtureFetch
    }),
    events: Object.freeze({
      targets: Object.freeze(['javascript', 'native']),
      executeTestCase: executeNodeEventTestCase
    }),
    targets: Object.freeze({
      native: Object.freeze({
        ...NODE_NATIVE_TARGET_DESCRIPTOR,
        target: 'native',
        targetId: 'node-native-host',
        runtimeClass: 'native',
        status: 'supported',
        automaticFallback: false,
        reporting: reportingTargetCapability,
        commands: Object.freeze({ compile: true, inspect: true, doctor: true, build: true, test: true, dev: true })
      }),
      javascript: NODE_JAVASCRIPT_TARGET_DESCRIPTOR
    }),
    execute: nodeRuntime.executeCanonicalProgram,
    prepareNativeExecution(invocation) {
      const native = { ...invocation.nativeArtifact, plan: invocation.applicationPlan };
      return (options) => require('./runtime/generated-output-test.js').executeNative(native, options, require('./runtime/incoming-body.js').executeNativeWithIncomingBody);
    },
    createGeneratedOutput: require('./runtime/generated-output.js').createGeneratedOutput,
    prepareNativeRequest: require('./runtime/incoming-body.js').prepareNativeRequest,
    createLoweringPlan(metadata, config = {}) {
      if (metadata.capabilities?.includes('request.body.transform') && !config.bodyTransform) throw new portableForwardingError('PULSE_TRANSFORM_UNAVAILABLE', 'Configure node.bodyTransform, node.generatedOutput and node.maxDurationMs.');
      if (metadata.capabilities?.includes('response.output') && !config.generatedOutput) throw new portableForwardingError('PULSE_OUTPUT_UNAVAILABLE', 'Configure node.generatedOutput and node.maxDurationMs.');
      if (metadata.capabilities?.includes('request.body.forward')) {
        if (!config.bodyForwarding) throw new portableForwardingError('PULSE_REQUEST_FORWARDING_UNAVAILABLE', 'Configure node.bodyForwarding and node.maxDurationMs.');
      }
      require('./config/s3.js').validateNodeS3Operations(metadata, config.bindings || {});
      require('./runtime/package-operations.js').validatePackageOperations(metadata, config.bindings);
      return canonicalProvider.createProviderLoweringPlan(metadata, nodeRuntime.NODE_PROVIDER_DESCRIPTOR, {
        grip: 'node-reference-broadcaster'
      });
    },
    inspectRealization(invocation) {
      const realization = nodeRealization(invocation.nativeArtifact);
      return normalizeProviderTargetResult({
        version: PROVIDER_TARGET_RESULT_VERSION,
        action: 'inspect-native',
        provider: 'node',
        target: 'native',
        status: 'inspected',
        automaticFallback: false,
        files: Object.freeze({}),
        build: null,
        realization,
        packaging: null
      });
    },
    writeTarget(invocation) {
      const realization = nodeRealization(invocation.nativeArtifact);
      const audit = invocation.nativeArtifact.guestAudit;
      return normalizeProviderTargetResult({
        version: PROVIDER_TARGET_RESULT_VERSION,
        action: 'write-native',
        provider: 'node',
        target: 'native',
        status: 'built',
        automaticFallback: false,
        files: Object.freeze({}),
        build: realization,
        realization,
        packaging: audit ? Object.freeze({
          version: PROVIDER_PACKAGING_AUDIT_VERSION,
          artifactSha256: invocation.nativeArtifact.finalArtifact.sha256,
          auditedSha256: audit.finalArtifact.sha256,
          authorized: audit.providerPackaging.authorized === true
        }) : null
      });
    }
  });
}

module.exports = defineProviderToolchain({
  version: 'pulse.provider-toolchain.v1',
  id: 'node',
  packageName: packageManifest.name,
  packageVersion: packageManifest.version,
  createDriver
});
