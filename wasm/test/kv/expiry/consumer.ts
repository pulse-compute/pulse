import type { PulseContext } from '@pulse-compute/runtime';

export default async function handler(ctx: PulseContext) {
  const command = await ctx.req.json<{
    operation: string; key: string; value: string; ttl: number; end: number; now: number;
  }>();
  const store = ctx.kv<string>('sessions');
  if (command.operation === 'revoke') {
    const result = await store.putExpiring(command.key, command.value, { ttl: command.ttl });
    return ctx.json(result);
  }
  if (command.operation === 'session') {
    const result = await store.insertIfAbsent(command.key, command.value, { ttl: command.end - command.now });
    return ctx.json(result);
  }
  if (command.operation === 'race') {
    const ttl = command.ttl;
    const result = await ctx.parallel({
      first: store.insertIfAbsent(command.key, 'a', { ttl }),
      second: ctx.kv<string>('sessions').insertIfAbsent(command.key, 'b', { ttl: 60 }),
      revoke: store.putExpiring('other', 'marker', { ttl: 900 })
    });
    return ctx.json(result);
  }
  const result = await store.insertIfAbsent(command.key, command.value, { ttl: command.ttl });
  return ctx.json(result);
}
