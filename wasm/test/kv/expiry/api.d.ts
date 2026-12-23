// Type-check fixture only. No public export or augmentation of the runtime.
import type {
  PulseContext, PulseKvConditionalResult, PulseKvNamespace, PulseParallelEffect,
} from '@pulse-compute/runtime';

export interface ExpiryOptions {
  /** Whole seconds from acceptance at the storage authority. */
  readonly ttl: number;
}

export type ExpiringInsertResult = PulseKvConditionalResult
  | { readonly status: 'not-stored'; readonly reason: 'invalid-options' | 'invalid-ttl' };
export type ExpiringPutResult = Exclude<ExpiringInsertResult, { status: 'conflict' }>;

export interface ExpiryNamespace<T> extends PulseKvNamespace<T> {
  insertIfAbsent(key: string, value: T): PulseParallelEffect<PulseKvConditionalResult>;
  insertIfAbsent(key: string, value: T, options: ExpiryOptions): PulseParallelEffect<ExpiringInsertResult>;
  putExpiring(key: string, value: T, options: ExpiryOptions): PulseParallelEffect<ExpiringPutResult>;
}

export type ExpiryContext = Omit<PulseContext, 'kv'> & {
  kv<T = unknown>(name: string): ExpiryNamespace<T>;
};
