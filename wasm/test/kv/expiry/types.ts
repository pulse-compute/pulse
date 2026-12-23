import type {
  PulseContext, PulseKvConditionalResult, PulseKvNamespace, PulseKvExpiryOptions,
  PulseKvExpiringInsertResult, PulseKvExpiringPutResult
} from '@pulse-compute/pulse';

declare const ctx: PulseContext;

async function consumer(endSeconds: number, nowSeconds: number) {
  const store = ctx.kv<string>('sessions');
  const unchanged: PulseKvNamespace<string> = store;
  const ordinary: boolean = await store.put('setting', 'on');
  const create: PulseKvConditionalResult = await store.insertIfAbsent('persistent', 'value');
  const expiry: PulseKvExpiryOptions = { ttl: 60 };
  const result: PulseKvExpiringInsertResult = await store.insertIfAbsent('claim', '1', { ttl: expiry.ttl });
  const batch = await ctx.parallel({
    session: store.insertIfAbsent('handle', 'record', { ttl: endSeconds - nowSeconds }),
    revoked: store.putExpiring('revoked/old', '1', { ttl: 28800 }),
  });
  const revoked: PulseKvExpiringPutResult = batch.revoked;
  if (revoked.status === 'unknown') {
    const reason: 'transport' | 'timeout' | 'unavailable' | 'protocol' = revoked.reason;
    void reason;
  }
  // @ts-expect-error Unconditional expiry writes never claim a predicate conflict.
  if (revoked.status === 'conflict') return;
  // @ts-expect-error An acknowledgement does not supply a generation.
  if (result.status === 'stored') return result.generation;
  // @ts-expect-error A revocation requires an explicit expiry.
  store.putExpiring('revoked', '1');
  // @ts-expect-error An explicit third argument cannot mean omission.
  store.insertIfAbsent('a', '1', undefined);
  // @ts-expect-error The only option is ttl in seconds.
  store.insertIfAbsent('a', '1', { ttlMs: 60 });
  // @ts-expect-error No conversion from strings.
  store.putExpiring('a', '1', { ttl: '60' });
  // @ts-expect-error The existing boolean put stays two-argument.
  store.put('a', '1', { ttl: 60 });
  // @ts-expect-error CAS semantics are unchanged.
  store.compareAndSwap('a', 'generation', '1', { ttl: 60 });
  void unchanged;
  return { ordinary, create };
}
void consumer;
