'use strict';

const runtimeHost = require('@pulse-compute/runtime/host');
const {
  createFastlyJavascriptBindingCapabilities,
  withFastlyBindingCapabilities
} = require('./bindings-adapter.js');
const { createFastlyJavascriptFetchCapability, withFastlyFetchCapability } = require('./fetch-adapter.js');
const { createFastlyJavascriptAssetsLookup } = require('./assets-adapter.js');
const { createFastlyJavascriptGripBroadcast } = require('./grip-broadcast.js');
const { createFastlyJavascriptJwtVerify } = require('./jwt-verifier.js');
const { withFastlyPackageEffectCapabilities } = require('./package-effects.js');
const { createFastlyJavascriptLogEmitter } = require('./logging.js');

const FASTLY_JAVASCRIPT_RUNTIME_HOST_VERSION = 'pulse.fastly-javascript-runtime-host.v1';

function isFastlyJavascriptApplication(value) {
  return runtimeHost.isRouterApplication(value) || typeof value === 'function';
}

function assertFastlyJavascriptApplication(value) {
  return runtimeHost.normalizeApplication(value);
}

function createFastlyJavascriptCapabilities(options = {}) {
  const bindingCapabilities = createFastlyJavascriptBindingCapabilities(options);
  const assetsLookup = createFastlyJavascriptAssetsLookup(options);
  const jwtVerify = createFastlyJavascriptJwtVerify({
    captureWallClock: options.jwtCaptureWallClock,
    secretLookup: bindingCapabilities.secret
  });
  const grip = options.bindings && options.bindings.grip;
  let configuredGripBroadcast;
  const gripBroadcast = grip && (grip.publishEndpoint || grip.publishUrl)
    ? (payload, execution) => {
        if (!configuredGripBroadcast) {
          configuredGripBroadcast = createFastlyJavascriptGripBroadcast({
            ...options,
            grip,
            secretLookup: bindingCapabilities.secret
          });
        }
        return configuredGripBroadcast(payload, execution);
      }
    : undefined;
  return withFastlyPackageEffectCapabilities(
    withFastlyFetchCapability(
      withFastlyBindingCapabilities({ time: () => runtimeHost.readWallTime(options.wallClock === undefined ? () => Date.now() : options.wallClock), ...options.capabilities }, { ...options, bindingCapabilities }),
      { ...options, fetchImplementation: options.fetchImplementation }
    ),
    {
      secretLookup: typeof options.apis?.SecretStore === 'function'
        && typeof options.bindings?.secretStore === 'string' && options.bindings.secretStore.trim()
        ? bindingCapabilities.secret : undefined,
      assetsLookup, gripBroadcast, jwtVerify,
      macSubtle: options.macSubtle, digestSubtle: options.digestSubtle
    }
  );
}

function requestHeaderPairs(request) {
  return Object.freeze(Array.from(request.headers.entries(), ([name, value]) => Object.freeze([name, value])));
}

const unavailableGeo = Object.freeze({ countryCode: undefined, region: undefined });
const unavailableDevice = Object.freeze({ isMobile: undefined, isTablet: undefined, isBot: undefined });
const unavailableExecution = Object.freeze({
  pop: undefined, region: undefined, traceId: undefined, geo: unavailableGeo, device: unavailableDevice
});

function deviceSnapshot(request, Device) {
  let snapshot;
  const flag = value => typeof value === 'boolean' ? value : undefined;
  return () => {
    if (snapshot) return snapshot;
    snapshot = unavailableDevice;
    try {
      const agent = request.headers.get('user-agent');
      if (!agent || agent.length > 4096 || new TextEncoder().encode(agent).length > 4096) return snapshot;
      const data = Device.lookup(agent);
      if (data) snapshot = Object.freeze({
        isMobile: flag(data.isMobile), isTablet: flag(data.isTablet), isBot: flag(data.isBot)
      });
    } catch {
      // Optional observations cache failures without surfacing the input or SDK error.
    }
    return snapshot;
  };
}

function geoSnapshot(readClientGeo) {
  let snapshot;
  return () => {
    if (!snapshot) {
      snapshot = unavailableGeo;
      try {
        const data = readClientGeo();
        const country = data?.country_code, region = data?.region;
        snapshot = Object.freeze({
          countryCode: typeof country === 'string' && /^[A-Z]{2}$/.test(country) ? country : undefined,
          region: typeof region === 'string' && /^[A-Z0-9]{1,3}$/.test(region) ? region : undefined
        });
      } catch {
        // A failed optional lookup is cached for the rest of this invocation.
      }
    }
    return snapshot;
  };
}

// One immutable view per HTTP execution. Even an unavailable value is cached.
function executionMetadata(request, { apis: { env, Device } = {}, readClientGeo }) {
  if (!env && !readClientGeo && !Device) return unavailableExecution;
  function field(key) {
    let loaded = false;
    let value;
    return () => {
      if (!loaded) {
        loaded = true;
        try {
          const candidate = env?.(key);
          if (typeof candidate === 'string' && /^[!-~]{1,64}$/.test(candidate)) value = candidate;
        } catch {
          // Optional observations must not fail the request.
        }
      }
      return value;
    };
  }
  return Object.freeze(Object.defineProperties({}, {
    pop: { enumerable: true, get: field('FASTLY_POP') },
    region: { enumerable: true, get: field('FASTLY_REGION') },
    traceId: { enumerable: true, get: field('FASTLY_TRACE_ID') },
    device: Device ? { enumerable: true, get: deviceSnapshot(request, Device) } : { enumerable: true, value: unavailableDevice },
    geo: readClientGeo ? { enumerable: true, get: geoSnapshot(readClientGeo) } : { enumerable: true, value: unavailableGeo }
  }));
}

async function executeFastlyJavascriptApplication(application, request, options = {}) {
  if (options.maxDurationMs !== undefined || options.requestBudget !== undefined) {
    throw new runtimeHost.PulseRuntimeContractError('PULSE_REQUEST_DURATION_UNSUPPORTED', 'Fastly JavaScript does not implement the request deadline; select Native.');
  }
  const capabilities = options.effectAdapter === undefined
    ? createFastlyJavascriptCapabilities(options)
    : undefined;
  return runtimeHost.executeApplication(assertFastlyJavascriptApplication(application), request, {
    capabilities,
    effectAdapter: options.effectAdapter,
    application: options.application,
    requestHeaders: options.requestHeaders || requestHeaderPairs(request),
    signal: options.signal || request.signal,
    maxEffects: options.maxEffects,
    maxRequestBodyBytes: options.maxRequestBodyBytes,
    maxFetchBodyBytes: options.maxFetchBodyBytes,
    fetchClock: options.fetchClock,
    maxStructuredBodyBytes: options.maxStructuredBodyBytes,
    maxBindingNameBytes: options.maxBindingNameBytes,
    maxBindingValueBytes: options.maxBindingValueBytes,
    maxKvNamespaceBytes: options.maxKvNamespaceBytes,
    maxKvKeyBytes: options.maxKvKeyBytes,
    maxKvValueBytes: options.maxKvValueBytes,
    maxKvValueDepth: options.maxKvValueDepth,
    maxKvValueEntries: options.maxKvValueEntries,
    binaryResources: options.binaryResources,
    schemaCodecs: options.schemaCodecs,
    strict: options.strict === true,
    target: 'javascript',
    provider: 'fastly',
    fastlyExecution: executionMetadata(request, options),
    reporting: options.reporting,
    log: options.log || createFastlyJavascriptLogEmitter({ console: options.console, logEndpoint: options.bindings?.logEndpoint, Logger: options.apis?.Logger }),
    redactionValues: options.redactionValues,
    onLogObservation: options.onLogObservation,
    onJsonTrace: options.onJsonTrace,
    onEffectObservation: options.onEffectObservation,
    onEffectSummary: options.onEffectSummary
  });
}

module.exports = Object.freeze({
  FASTLY_JAVASCRIPT_RUNTIME_HOST_VERSION,
  PulseRuntimeContractError: runtimeHost.PulseRuntimeContractError,
  createFastlyJavascriptAssetsLookup,
  createFastlyJavascriptBindingCapabilities,
  createFastlyJavascriptCapabilities,
  createFastlyJavascriptFetchCapability,
  createFastlyJavascriptGripBroadcast,
  createFastlyJavascriptJwtVerify,
  createFastlyJavascriptLogEmitter,
  assertFastlyJavascriptApplication,
  executeFastlyJavascriptApplication,
  isFastlyJavascriptApplication,
  requestHeaderPairs
});
