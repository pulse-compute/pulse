/** Host integration only. Pass an immutable trusted directory emitted by pulse build. */
export interface NodeLauncherOptions {
  target: 'native' | 'javascript';
  buildDir: string;
  /** Default 127.0.0.1. Set explicitly for container ingress. */
  host?: string;
  /** Default 8787; 0 requests an ephemeral port. */
  port?: number;
  /** Reserved GET/HEAD endpoint; default /_pulse/ready. */
  readinessPath?: string;
  /** One request budget across body admission, effects and response completion. 1–30000; default 10000. */
  maxDurationMs?: number;
  /** Drain grace period, 1–30000; default 10000. */
  shutdownTimeoutMs?: number;
  /** Header admission timeout, 1–30000; default 10000. */
  headersTimeoutMs?: number;
  /** Idle keep-alive timeout, 1–30000; default 5000. */
  keepAliveTimeoutMs?: number;
  /** Each 1–2097152; defaults 65536. */
  maxRequestBodyBytes?: number;
  maxFetchBodyBytes?: number;
  /** Each 1–65536; defaults 128, 128, 512 respectively. */
  maxEffects?: number;
  maxConcurrentRequests?: number;
  maxConnections?: number;
  /** Optional fixed request-owner pools. Limits sum to maxConcurrentRequests; no borrowing or waiting queue. */
  admission?: Readonly<{
    partitions: Readonly<Record<string, number>>;
    defaultPartition: string;
    /** Longest segment-prefix match; method-specific wins ties. Omit method to match all methods. */
    routes: readonly Readonly<{ partition: string; pathPrefix: string; method?: string }>[];
  }>;
  /** Optional trusted, fast host callback. Payload-free records; exceptions are counted and isolated. */
  onObservation?: (observation: NodeLauncherObservation) => void;
  /** Maximum effect/cleanup detail records per request, 0–4096; default 64. Summaries are separate. */
  maxObservationsPerRequest?: number;
  /** Explicit outbound fetch authorization; default false. */
  networkFetch?: boolean;
  /** Strict structured JSON policy; default true. Development profile values are not loaded. */
  strict?: boolean;
  /** Explicit host grants; HTTPS origin is a trusted termination setting, never inferred from forwarding headers. */
  packageBindings?: Readonly<Record<string, {
    package: string; contractId: string; artifact: string; operations: readonly string[];
    secret: string; keyId: string; keyVersion: string; trustDomain: string; origin: string;
  }>>;
  /** Explicit fixed S3 binding and secret references. Uploads require networkFetch and maxUploadBytes. */
  s3?: Readonly<Record<string, {
    endpoint: string; region: string; bucket: string; accessKeyIdSecret: string; secretAccessKeySecret: string;
    sessionTokenSecret?: string; maxTextBytes?: number; maxUploadBytes?: number; signedUploadPrefix?: string; timeoutMs?: number;
  }>>;
  config?: Readonly<Record<string, string>>;
  secrets?: Readonly<Record<string, string>>;
  /** In-memory reference KV seed. Reset on restart; no durability promise. */
  kv?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}
export interface NodeWorkCounters {
  readonly started: number;
  readonly settled: number;
  readonly failed: number;
  readonly pending: number;
  readonly peak: number;
  /** Sum of operation durations, including overlapping operations; not CPU time. */
  readonly durationMs: number;
}
export interface NodeAdmissionPartitionStatus {
  readonly name: string;
  readonly maxConcurrentRequests: number;
  readonly ownedRequests: number;
  readonly availableRequests: number;
  readonly peakOwnedRequests: number;
  readonly requestsStarted: number;
  readonly admissionRejected: number;
  readonly oldestOwnedRequestAgeMs: number | null;
  readonly effects: Readonly<NodePendingWorkStatus>;
  readonly cleanup: Readonly<NodePendingWorkStatus>;
}
export interface NodeLauncherObservationStatus {
  /** Present only with configured admission partitions; lifetime accounting spans restarts. */
  readonly partitions?: readonly Readonly<NodeAdmissionPartitionStatus>[];
  readonly requestsStarted: number;
  readonly requestsCompleted: number;
  readonly requestsFailed: number;
  readonly requestsCancelled: number;
  readonly deadlinesExceeded: number;
  readonly admissionRejected: number;
  readonly unknownWrites: number;
  readonly forcedDrains: number;
  readonly ownedRequests: number;
  /** Monotonic milliseconds since admission of the oldest still-owned request, across generations; null when none. */
  readonly oldestOwnedRequestAgeMs: number | null;
  readonly peakOwnedRequests: number;
  readonly lateSettlements: number;
  readonly observationsDropped: number;
  readonly observerErrors: number;
  readonly effects: Readonly<NodePendingWorkStatus>;
  readonly cleanup: Readonly<NodePendingWorkStatus>;
}
interface NodePendingWorkStatus extends NodeWorkCounters {
  /** Monotonic milliseconds since the oldest unsettled operation started; null when none. */
  readonly oldestPendingAgeMs: number | null;
}
export type NodeLauncherObservation = Readonly<{
  version: 'pulse.node-observation.v1';
  generation: number;
  target: 'native' | 'javascript';
  /** Host-configured partition name for attributed request records; absent for global records. */
  partition?: string;
} & (
  { type: 'admission-rejected'; reason: 'capacity' | 'draining' | 'invalid-request' } |
  { type: 'drain-completed'; forced: boolean; pendingEffects: number; pendingCleanup: number; ownedRequests: number } |
  { type: 'request-completed'; requestId: number; outcome: 'completed' | 'failed' | 'cancelled' | 'deadline';
    status: number | null; durationMs: number;
    phases: Readonly<{ admissionMs: number; executionMs: number; responseMs: number }>;
    effects: Readonly<NodeWorkCounters>; cleanup: Readonly<NodeWorkCounters> } |
  { type: 'effect-started' | 'cleanup-started'; requestId: number; kind: string; operationId: number } |
  { type: 'effect-settled' | 'cleanup-settled'; requestId: number; kind: string; operationId: number;
    outcome: 'completed' | 'failed'; durationMs: number; late: boolean } |
  { type: 'write-outcome'; requestId: number; outcome: 'unknown'; mayHaveCommitted: true }
)>;
export interface NodeLauncherStatus {
  readonly state: 'created' | 'starting' | 'ready' | 'draining' | 'stopped';
  readonly target: 'native' | 'javascript';
  readonly buildId: string;
  readonly activeRequests: number;
  readonly generation: number;
  /** Lifetime counters, including outstanding work from previous generations. */
  readonly observation: Readonly<NodeLauncherObservationStatus>;
  readonly address: Readonly<{ host: string; port: number }> | null;
}
export interface NodeLauncherCloseResult {
  readonly forced: boolean;
  readonly abortedRequests: number;
  /** Snapshot at drain completion; forced close does not claim these have settled. */
  readonly pendingEffects: number;
  readonly pendingCleanup: number;
}
export interface NodeLauncher {
  /** Resolves after validated host initialization and successful listen. Idempotent while ready/starting. */
  start(): Promise<NodeLauncherStatus>;
  /** Immediately withdraws readiness, then drains. Does not install process handlers or call process.exit. */
  close(): Promise<NodeLauncherCloseResult>;
  status(): NodeLauncherStatus;
}
export function createNodeLauncher(options: NodeLauncherOptions): NodeLauncher;
