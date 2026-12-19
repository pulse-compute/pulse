const { normalizeReturningPin } = require('../src/toolchain/returning-pin.js') as { normalizeReturningPin(value: string): string };
const { normalizeFastlyLogEndpoint } = require('../src/toolchain/logging.js') as { normalizeFastlyLogEndpoint(value?: string): string | undefined };
const { normalizeBodyForwarding } = require('../src/toolchain/body-forwarding.js') as { normalizeBodyForwarding(value: PulseFastlyBodyForwardingOptions | undefined, maxDurationMs?: number): PulseFastlyBodyForwardingOptions | undefined };
const { normalizeFastlyMaxWasmBytes } = require('../src/build/wasm-budget.js') as { normalizeFastlyMaxWasmBytes(value?: number): number };
const { normalizeRequestDuration } = require('@pulse-compute/runtime/host') as { normalizeRequestDuration(value?: number): number | undefined };
const { normalizeTimeoutDiagnostics } = require('../src/toolchain/timeout-diagnostics.js') as { normalizeTimeoutDiagnostics(value?: boolean, maxDurationMs?: number): boolean };
import FASTLY_CONFIG_SCHEMA from './config-schema.json';

type FastlySchemaRule = Readonly<{ kind: string; default?: unknown }>;
const fastlySchemaFields = FASTLY_CONFIG_SCHEMA.fields as Readonly<Record<string, FastlySchemaRule>>;
const fastlyDefaults = Object.freeze(Object.fromEntries(Object.entries(fastlySchemaFields).filter(([, rule]) => Object.prototype.hasOwnProperty.call(rule, 'default')).map(([key, rule]) => [key, rule.default]))) as Readonly<Record<string, unknown>>;

export const FASTLY_PROVIDER_API_VERSION = 'pulse.provider-fastly-api.v2' as const;

export interface PulseFastlyGripOptions {
  readonly fanoutBackend?: string;
  readonly publishEndpoint?: string;
  readonly publishUrl?: string;
  readonly publishBackend?: string;
  readonly authentication?: {
    readonly scheme?: 'bearer';
    readonly secretRef: string;
  };
  readonly directHold?: boolean;
}

export interface PulseFastlyLocalOptions {
  readonly networkFetch?: boolean;
}

export interface PulseFastlyBodyForwardingOptions {
  readonly requestMaxBytes: number;
  readonly responseMaxBytes: number;
}

export interface PulseFastlyProviderOptions {
  /** Inclusive final Native Wasm byte budget; default 4 MiB. */
  readonly maxWasmBytes?: number;
  readonly maxDurationMs?: number;
  /** Build-time Native timeout diagnostics; default false. Requires maxDurationMs. */
  readonly timeoutDiagnostics?: boolean;
  /** Experimental Native metered pump; final close hands delivery to Fastly. */
  readonly bodyForwarding?: PulseFastlyBodyForwardingOptions;
  /** Explicit grant for the reviewed Fastly Native returning package operations. */
  readonly returningSha256?: string;
  /** Named production log stream; omitted preserves stdout. */
  readonly logEndpoint?: string;
  readonly configStore?: string;
  readonly secretStore?: string;
  readonly kv?: Readonly<Record<string, string>>;
  readonly backends?: Readonly<Record<string, string>>;
  readonly dynamicBackends?: boolean;
  readonly grip?: PulseFastlyGripOptions;
  readonly name?: string;
  readonly description?: string;
  readonly authors?: readonly string[];
  readonly local?: PulseFastlyLocalOptions;
}

export interface PulseFastlyProviderConfig {
  readonly maxDurationMs?: number;
  readonly timeoutDiagnostics?: boolean;
  /** Experimental Native metered pump; final close hands delivery to Fastly. */
  readonly bodyForwarding?: PulseFastlyBodyForwardingOptions;
  readonly kind: 'fastly';
  readonly version: typeof FASTLY_PROVIDER_API_VERSION;
  readonly bindings: {
    readonly returningSha256?: string;
    readonly logEndpoint?: string;
    readonly configStore: string;
    readonly secretStore: string;
    readonly kv: Readonly<Record<string, string>>;
    readonly backends: Readonly<Record<string, string>>;
    readonly grip?: {
      readonly fanoutBackend?: string;
      readonly publishEndpoint?: string;
      readonly publishUrl?: string;
      readonly publishBackend?: string;
      readonly authentication?: {
        readonly scheme: 'bearer';
        readonly secretRef: string;
      };
      readonly directHold: boolean;
    };
    readonly dynamicBackends: boolean;
  };
  readonly build: {
    readonly maxWasmBytes: number;
    readonly name: string;
    readonly description: string;
    readonly authors: readonly string[];
    readonly language: 'other';
  };
  readonly local: {
    readonly networkFetch: boolean;
  };
  readonly providerSpecificUserland: false;
}

function stringMap(input: Readonly<Record<string, string>> | undefined): Readonly<Record<string, string>> {
  return Object.freeze(Object.fromEntries(Object.entries(input ?? {}).map(([key, value]) => [String(key), String(value)])));
}

function gripAuthentication(input: PulseFastlyGripOptions['authentication'] | undefined): NonNullable<PulseFastlyProviderConfig['bindings']['grip']>['authentication'] {
  if (input === undefined) return undefined;
  const scheme = String(input.scheme ?? 'bearer').toLowerCase();
  if (scheme !== 'bearer') throw new TypeError('fastly.grip.authentication.scheme must be bearer.');
  return Object.freeze({
    scheme: 'bearer' as const,
    secretRef: String(input.secretRef),
  });
}

function gripBindings(input: PulseFastlyGripOptions | undefined): NonNullable<PulseFastlyProviderConfig['bindings']['grip']> {
  return Object.freeze({
    fanoutBackend: input?.fanoutBackend === undefined ? undefined : String(input.fanoutBackend),
    publishEndpoint: input?.publishEndpoint === undefined ? undefined : String(input.publishEndpoint),
    publishUrl: input?.publishUrl === undefined ? undefined : String(input.publishUrl),
    publishBackend: input?.publishBackend === undefined ? undefined : String(input.publishBackend),
    authentication: gripAuthentication(input?.authentication),
    directHold: input?.directHold === undefined ? Boolean(fastlyDefaults['fastly.grip.directHold']) : input.directHold !== false
  });
}

export function fastly(options: PulseFastlyProviderOptions = {}): PulseFastlyProviderConfig {
  const normalizedGrip = options.grip === undefined ? undefined : gripBindings(options.grip);
  return Object.freeze({
    kind: 'fastly',
    maxDurationMs: normalizeRequestDuration(options.maxDurationMs),
    ...(options.timeoutDiagnostics === undefined ? {} : { timeoutDiagnostics: normalizeTimeoutDiagnostics(options.timeoutDiagnostics, options.maxDurationMs) }),
    bodyForwarding: normalizeBodyForwarding(options.bodyForwarding, options.maxDurationMs),
    version: FASTLY_PROVIDER_API_VERSION,
    bindings: Object.freeze({
      ...(options.returningSha256 === undefined ? {} : { returningSha256: normalizeReturningPin(options.returningSha256) }),
      ...(options.logEndpoint === undefined ? {} : { logEndpoint: normalizeFastlyLogEndpoint(options.logEndpoint) }),
      configStore: String(options.configStore ?? fastlyDefaults['fastly.configStore']),
      secretStore: String(options.secretStore ?? fastlyDefaults['fastly.secretStore']),
      kv: stringMap(options.kv),
      backends: stringMap(options.backends),
      ...(normalizedGrip ? { grip: normalizedGrip } : {}),
      dynamicBackends: options.dynamicBackends === undefined ? Boolean(fastlyDefaults['fastly.dynamicBackends']) : options.dynamicBackends === true
    }),
    build: Object.freeze({
      maxWasmBytes: normalizeFastlyMaxWasmBytes(options.maxWasmBytes),
      name: String(options.name ?? fastlyDefaults['fastly.name']),
      description: String(options.description ?? fastlyDefaults['fastly.description']),
      authors: Object.freeze((options.authors ?? (Array.isArray(fastlyDefaults['fastly.authors']) ? fastlyDefaults['fastly.authors'] : [])).map(String)),
      language: 'other'
    }),
    local: Object.freeze({ networkFetch: Boolean(options.local?.networkFetch ?? fastlyDefaults['fastly.local.networkFetch']) }),
    providerSpecificUserland: false
  });
}
