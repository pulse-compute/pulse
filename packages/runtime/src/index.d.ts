export type HeaderPair = readonly [name: string, value: string];

declare const pulseEffectBrand: unique symbol;
declare const pulseParallelEffectBrand: unique symbol;
declare const pulseEffectsBrand: unique symbol;
declare const incomingBodyBrand: unique symbol;
declare const packageResponseBrand: unique symbol;

/**
 * Web Response produced or adopted by a supported package facade.
 * Type-only marker, not a runtime property or proof of ownership. Native source
 * admission, provider eligibility and request-owned body handling still apply.
 */
export interface PulsePackageResponse extends Response {
  readonly [packageResponseBrand]: true;
}

/** Single-use opaque marker, admitted inline for a configured fetch body or S3 upload. */
export interface PulseIncomingBody { readonly [incomingBodyBrand]: true; }

export interface PulseEffect<T> extends Promise<T> {
  readonly [pulseEffectBrand]: T;
}

/** An externally dispatched Pulse effect that may be a member of ctx.parallel(). */
export interface PulseParallelEffect<T> extends PulseEffect<T> {
  readonly [pulseParallelEffectBrand]: true;
}

/** Single-use execution-owned bounded collection. Add inline effects, then explicitly flush. */
export interface PulseEffects<T> {
  readonly [pulseEffectsBrand]: T;
  add(effect: PulseParallelEffect<T>): void;
}

export type PulseEffectResult<T> = T extends PulseEffect<infer Result> ? Result : never;
export type PulseParallelResult<T extends Readonly<Record<string, PulseParallelEffect<unknown>>>> = {
  readonly [Key in keyof T]: PulseEffectResult<T[Key]>;
};

export interface PulseRequest {
  readonly method: string;
  readonly url: string;
  readonly path: string;
  readonly headers: readonly HeaderPair[];
  header(name: string): string | undefined;
  body(): PulseIncomingBody;
  /** Experimental finite UTF-8 transform input; Node bodyTransform opt-in required. */
  readTextChunk(): PulseEffect<{ readonly done: boolean; readonly text: string }>;
  text(): PulseEffect<string>;
  json<T = unknown>(schemaId?: string): PulseEffect<T>;
}

export interface PulseFetchInitBase {
  readonly method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';
  readonly headers?: Readonly<Record<string, string>> | readonly HeaderPair[];
  readonly timeoutMs?: number;
  /** Collect transport failures and member timeouts; execution failures remain fatal. */
  readonly errors?: 'collect';
  readonly timing?: boolean;
}

export type PulseFetchInit = PulseFetchInitBase & (
  | { readonly body?: never; readonly json?: never; readonly schema?: never }
  | { readonly body: string | PulseIncomingBody; readonly json?: never; readonly schema?: never }
  | { readonly body?: never; readonly json: unknown; readonly schema?: string }
);

export interface PulseStructuredResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly kind: string;
  readonly bodyClass: 'structured';
  readonly headers: readonly HeaderPair[];
  header(name: string): string | undefined;
  text(): PulseEffect<string>;
  json<T = unknown>(schemaId?: string): PulseEffect<T>;
}

export interface PulseOpaqueResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly kind: 'stream';
  readonly bodyClass: 'opaque';
  readonly headers: readonly HeaderPair[];
  header(name: string): string | undefined;
  /** Opaque host-owned handle. It is returnable but not inspectable or iterable. */
  readonly bodyHandle: unknown;
  /** Opaque pass-through bodies cannot be inspected. */
  text(): never;
  /** Opaque pass-through bodies cannot be inspected. */
  json<T = unknown>(schemaId?: string): never;
}

export type PulseFetchResponse = PulseStructuredResponse | PulseOpaqueResponse;

export interface PulseFetchError {
  readonly code: 'PULSE_FETCH_NETWORK' | 'PULSE_FETCH_TIMEOUT';
}
export type PulseFetchOutcome<T> =
  | { readonly status: 'fulfilled'; readonly value: T }
  | { readonly status: 'rejected'; readonly error: PulseFetchError };
export type PulseTimedFetchOutcome<T> = PulseFetchOutcome<T> & { readonly elapsedMs: number | null };
export type PulseFetchValue<T, Collect extends boolean, Timed extends boolean = false> = Timed extends true
  ? (Collect extends true ? PulseFetchOutcome<T> : { readonly status: 'fulfilled'; readonly value: T }) & { readonly elapsedMs: number | null }
  : Collect extends true ? PulseFetchOutcome<T> : T;
export interface PulseFetchOperation<Collect extends boolean = false, Timed extends boolean = false> extends PulseParallelEffect<PulseFetchValue<PulseOpaqueResponse, Collect, Timed>> {
  /** Project a successful JSON response and retain its HTTP status. Non-2xx responses carry null. */
  jsonWithStatus<T = unknown>(schemaId: string): PulseParallelEffect<PulseFetchValue<{ readonly status: number; readonly value: T | null }, Collect, Timed>>;
  text(): PulseParallelEffect<PulseFetchValue<string, Collect, Timed>>;
  json<T = unknown>(schemaId?: string): PulseParallelEffect<PulseFetchValue<T, Collect, Timed>>;
}

export interface PulseResult {
  readonly status: number;
  readonly kind: string;
  readonly bodyClass: 'structured' | 'opaque';
  readonly headers: readonly HeaderPair[];
}

export interface PulseResponseOptions {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>> | readonly HeaderPair[];
}

export interface PulseJsonResponseOptions extends PulseResponseOptions {
  /** Exact schema ID declared by the project. */
  readonly schema?: string;
}

export interface PulseState {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

export interface PulseLogger {
  error(message: string): void;
  warn(message: string): void;
  info(message: string): void;
  debug(message: string): void;
}

// Opaque, bounded string. It is neither an application version nor a number.
export type PulseKvGeneration = string;
export type PulseKvReadFailureReason =
  | 'invalid-key' | 'configuration' | 'not-authorized' | 'throttled'
  | 'unavailable' | 'transport' | 'timeout' | 'protocol' | 'too-large' | 'invalid-value';
export type PulseKvVersionedResult<T> =
  | { readonly status: 'found'; readonly value: T; readonly generation: PulseKvGeneration }
  | { readonly status: 'not-found' }
  | { readonly status: 'failed'; readonly reason: PulseKvReadFailureReason };

export type PulseKvNotStoredReason =
  | 'invalid-key' | 'invalid-value' | 'invalid-generation' | 'too-large'
  | 'configuration' | 'not-authorized' | 'throttled' | 'rejected'
  | 'unavailable' | 'transport' | 'timeout' | 'protocol';
export type PulseKvConditionalResult =
  | { readonly status: 'stored' }
  | { readonly status: 'conflict' }
  | { readonly status: 'not-stored'; readonly reason: PulseKvNotStoredReason }
  | { readonly status: 'unknown'; readonly reason: 'transport' | 'timeout' | 'unavailable' | 'protocol' };

export interface PulseKvExpiryOptions {
  /** Whole seconds from storage acceptance, in the range 1 through 4,294,967,295. */
  readonly ttl: number;
}
export type PulseKvExpiringInsertResult = PulseKvConditionalResult
  | { readonly status: 'not-stored'; readonly reason: 'invalid-options' | 'invalid-ttl' };
export type PulseKvExpiringPutResult = Exclude<PulseKvExpiringInsertResult, { status: 'conflict' }>;

export interface PulseKvListOptions {
  /** Required page size, an integer from 1 through 100. No automatic traversal. */
  readonly limit: number;
  readonly prefix?: string;
  /** Opaque provider cursor; reuse only with the same store, prefix and provider. */
  readonly cursor?: string;
}
export type PulseKvListResult =
  | { readonly status: 'listed'; readonly keys: readonly string[]; readonly cursor: string | null }
  | { readonly status: 'failed'; readonly reason: PulseKvReadFailureReason | 'invalid-options' | 'invalid-cursor' };
export type PulseKvDeleteResult =
  | { readonly status: 'deleted' }
  | { readonly status: 'not-found' }
  | { readonly status: 'not-deleted'; readonly reason: PulseKvNotStoredReason }
  | { readonly status: 'unknown'; readonly reason: 'transport' | 'timeout' | 'unavailable' | 'protocol' };

declare const binaryBody: unique symbol;
/** Immutable, request-local Fastly Native body. No byte access or JSON conversion. */
export interface PulseBinaryBody {
  readonly [binaryBody]: true;
  readonly byteLength: number;
  /** Present when the application selects the SHA-256 digest realization. */
  readonly sha256?: string;
}

export interface PulseKvNamespace<T = unknown> {
  /** Fastly Native. Raw bytes without a JSON envelope, 64 KiB total per request. */
  getBytes(key: string): PulseParallelEffect<PulseKvVersionedResult<PulseBinaryBody>>;
  list(options: PulseKvListOptions): PulseParallelEffect<PulseKvListResult>;
  delete(key: string): PulseParallelEffect<PulseKvDeleteResult>;
  getVersioned(key: string): PulseParallelEffect<PulseKvVersionedResult<T>>;
  insertIfAbsent(key: string, value: T): PulseParallelEffect<PulseKvConditionalResult>;
  insertIfAbsent(key: string, value: T, options: PulseKvExpiryOptions): PulseParallelEffect<PulseKvExpiringInsertResult>;
  putExpiring(key: string, value: T, options: PulseKvExpiryOptions): PulseParallelEffect<PulseKvExpiringPutResult>;
  compareAndSwap(key: string, generation: PulseKvGeneration, value: T): PulseParallelEffect<PulseKvConditionalResult>;
  get(key: string): PulseParallelEffect<T | undefined>;
  put(key: string, value: T): PulseParallelEffect<boolean>;
}

export type PulseEmitEvent<Payload = unknown> =
  | Readonly<{ schema: string; payload: Payload }>
  | Readonly<{ schema: null; payload?: never }>;

/** One provider wall-clock sample. This is neither monotonic nor a commit timestamp. */
export type PulseTimeResult =
  | { readonly status: 'ok'; readonly unixEpochMs: number; readonly iso8601: string }
  | { readonly status: 'failed'; readonly reason: 'unavailable' | 'invalid-clock' };

/** Plane-neutral authority shared by one isolated HTTP request or event invocation. */
declare const binaryResourceView: unique symbol;
export interface PulseBinaryResourceView {
  readonly [binaryResourceView]: true;
  readonly byteLength: number;
  readU8(offset: number): number;
  readU32LE(offset: number): number;
  readF32LE(offset: number): number;
  /** Strict UTF-8 scalar slice, at most 12,288 bytes, owned by this execution. */
  readUtf8(offset: number, byteLength: number): string;
}

export interface PulseNumericWorkspace {
  readonly length: number;
  [index: number]: number;
}

/** Schema-bound input borrowed read-only for one synchronous computation. */
export type PulseReadonly<Input> = Input extends object
  ? { readonly [Key in keyof Input]: PulseReadonly<Input[Key]> }
  : Input;

/** A computation has only invocation-owned resource views and numeric workspaces. */
export interface PulseComputationContext {
  readonly resources: PulseExecutionContext['resources'];
  readonly workspace: PulseExecutionContext['workspace'];
}

/** Imported named project function; the compiler validates its bounded body. */
export type PulseComputation<Input extends object, Output extends object> = (
  ctx: PulseComputationContext,
  input: PulseReadonly<Input>
) => Output extends PromiseLike<unknown> ? never : Output;

/** Both IDs must be literal strings registered in the project schema registry. */
export interface PulseCallSchemas {
  readonly inputSchema: string;
  readonly outputSchema: string;
}

export interface PulseExecutionContext {
  /** Fresh zero-initialized cells; literal capacity 1..1024, at most four per execution. */
  readonly workspace: { numbers(capacity: number): PulseNumericWorkspace };
  /** Literal logical identity; the immutable view must not escape this execution. */
  readonly resources: { map(id: string): PulseBinaryResourceView };
  /** Validate/project a value through a literal registered schema and return bounded JSON text. */
  encodeJson(value: unknown, schemaId: string): string;
  /** Decode bounded application-owned JSON text through a literal registered schema. */
  decodeJson<T = unknown>(text: string, schemaId: string): T;
  /** Fresh sample at dispatch, UTC 1970–9999, integer Unix milliseconds. */
  readonly time: { now(): PulseParallelEffect<PulseTimeResult> };
  readonly state: PulseState;
  readonly log: PulseLogger;
  fetch(url: string, init: PulseFetchInit & { readonly errors: 'collect'; readonly timing: true }): PulseFetchOperation<true, true>;
  fetch(url: string, init: PulseFetchInit & { readonly errors?: undefined; readonly timing: true }): PulseFetchOperation<false, true>;
  fetch(url: string, init: PulseFetchInit & { readonly errors: 'collect'; readonly timing?: false }): PulseFetchOperation<true>;
  fetch(url: string, init?: PulseFetchInit & { readonly errors?: undefined; readonly timing?: false }): PulseFetchOperation;
  fetch(url: string, init: PulseFetchInit): PulseFetchOperation<boolean, boolean>;
  /** Portable capacity is a literal integer from 1 to 32. */
  effects<T = unknown>(options: { readonly max: number }): PulseEffects<T>;
  parallel<T>(effects: PulseEffects<T>): PulseEffect<readonly T[]>;
  /** Dispatches a statically keyed group of independent Pulse effects and rejoins in property order. */
  parallel<const T extends Readonly<Record<string, PulseParallelEffect<unknown>>>>(effects: T): PulseEffect<PulseParallelResult<T>>;
  readonly config: { get(name: string): PulseParallelEffect<string | undefined> };
  readonly secret: { get(name: string): PulseParallelEffect<string | undefined> };
  kv<T = unknown>(name: string): PulseKvNamespace<T>;
  emit<Payload = unknown>(
    type: string,
    event: Readonly<{ schema: string; payload: Payload }>
  ): PulseParallelEffect<void>;
  emit(
    type: string,
    event: Readonly<{ schema: null; payload?: never }>
  ): PulseParallelEffect<void>;
}

/** HTTP request execution context. */
export interface PulseContext extends PulseExecutionContext {
  /**
   * Synchronously validate/copy input, run an imported computation and return its
   * owned validated result. Node Native, Fastly Native and explicit Node JavaScript.
   * Up to 16 static sites; no await, nested calls, call-in-loop or dynamic targets.
   * Source admission enforces literal schemas, target identity and body restrictions.
   */
  call<Input extends object, Output extends object>(
    target: PulseComputation<Input, Output>, input: Input, schemas: PulseCallSchemas
  ): Output;
  /** Experimental Node output: opt-in, finite, request-owned UTF-8 writes. */
  readonly output: {
    start(options?: PulseResponseOptions): PulseEffect<void>;
    write(text: string): PulseEffect<void>;
    close(): PulseResult;
  };
  readonly req: PulseRequest;
  /** Fastly Compute HTTP only. Portable contexts and tests can omit this snapshot. */
  readonly fastly?: {
    readonly pop: string | undefined;
    readonly region: string | undefined;
    /** Fastly sandbox identifier. May span requests in a reused sandbox. */
    readonly traceId: string | undefined;
    /** Approximate location of the downstream peer, which may be a relay. */
    readonly geo: {
      readonly countryCode: string | undefined;
      readonly region: string | undefined;
    };
    /** Independent hints from the request's User-Agent. Unknown flags are undefined. */
    readonly device: {
      readonly isMobile: boolean | undefined;
      readonly isTablet: boolean | undefined;
      readonly isBot: boolean | undefined;
    };
  };
  json(value: unknown, descriptor?: PulseJsonResponseOptions | string): PulseResult;
  text(value: string, options?: PulseResponseOptions): PulseResult;
  response(input?: PulseResponseOptions & { readonly body?: string | PulseBinaryBody }): PulseResult;
}

export interface PulseRouteContext extends PulseContext {
  /** Returns the named static route parameter for the matched Router path. */
  param(name: string): string | undefined;
}

export interface PulseEvent<Payload = unknown> {
  readonly type: string;
  readonly payload: Payload;
}

/** Non-HTTP event execution context. Event handlers cannot access request or response fields. */
export interface PulseEventContext<Payload = unknown> extends PulseExecutionContext {
  readonly event: PulseEvent<Payload>;
}

export type PulseEventHandler<Payload = unknown, Result = void> = (ctx: PulseEventContext<Payload>) => Promise<Result>;

export type HandlerResult = PulseResult | PulseFetchResponse | PulsePackageResponse;
export type Handler = (ctx: PulseContext) => Promise<HandlerResult>;
/** Terminal Router control transfer. The current handler never resumes after this value is returned. */
export type RouterNext = (error?: unknown) => never;
export type RouteHandler = (ctx: PulseRouteContext, next: RouterNext) => Promise<HandlerResult>;
export type RouterMiddleware = (ctx: PulseContext, next: RouterNext) => Promise<HandlerResult>;
export type RouterErrorHandler = (error: unknown, ctx: PulseContext, next: RouterNext) => Promise<HandlerResult>;

/** Canonical Pulse-prefixed aliases. They do not create a second handler or Router algebra. */
export type PulseHandlerResult = HandlerResult;
export type PulseHandler = Handler;
export type PulseRouteHandler = RouteHandler;
export type PulseMiddleware = RouterMiddleware;
export type PulseErrorHandler = RouterErrorHandler;

/**
 * Static authoring marker compiled by Pulse. Router instances are not runtime dispatchers.
 * Canonical v2 supports terminal middleware/error transfer, get/head/post/put/patch/delete routes,
 * fallthrough, and acyclic static mounts.
 */
export declare class Router {
  use(handler: RouterMiddleware): this;
  use(path: string, handler: RouterMiddleware): this;
  get(path: string, handler: RouteHandler): this;
  head(path: string, handler: RouteHandler): this;
  post(path: string, handler: RouteHandler): this;
  put(path: string, handler: RouteHandler): this;
  patch(path: string, handler: RouteHandler): this;
  delete(path: string, handler: RouteHandler): this;
  /** Enter the child once only when request state strictly equals the literal string; a miss skips the entire child. */
  mount(path: string, router: Router, eligibility?: { readonly state: string; readonly equals: string }): this;
  error(handler: RouterErrorHandler): this;
}

export declare const RUNTIME_API_VERSION: 'pulse.runtime-authoring.v5';
export declare const ROUTER_API_VERSION: 'pulse.router-authoring.v2';
