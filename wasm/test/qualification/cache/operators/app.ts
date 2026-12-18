import { Router } from '@pulse-compute/runtime';
import { lookup, fill, cancel } from '@outside/cache-fixture';

const app = new Router();

app.get('/page', async ctx => {
  const current = await ctx.fetch('https://origin.test/current', {
    headers: { 'x-access': ctx.req.header('x-access') }
  });
  const key = '' + (current.header('x-winner') || '');
  if (current.status !== 200 || !key) return ctx.text('denied', { status: 403 });
  // This synthetic publication has exactly one valid representation per winner.
  const expected = 'edition·' + key + '·✓';

  if (current.header('x-cache-mode') !== 'enabled') {
    ctx.log.info('cache.v1 bypass');
    const direct = await ctx.fetch('https://origin.test/value');
    const bytes = direct.text();
    if (direct.status !== 200 || bytes !== expected) {
      ctx.log.info('cache.v1 error');
      return ctx.text('invalid', { status: 502 });
    }
    const fresh = await ctx.fetch('https://origin.test/verify', {
      headers: { 'x-access': ctx.req.header('x-access') }
    });
    if (fresh.status !== 200) return ctx.text('denied', { status: 403 });
    if (fresh.header('x-winner') !== key) return ctx.text('changed', { status: 409 });
    return ctx.text(bytes, { headers: { 'cache-control': 'private, no-store' } });
  }

  const start = await ctx.time.now();
  const found = await lookup(ctx, key);
  const end = await ctx.time.now();
  if (start.status === 'ok' && end.status === 'ok' && end.unixEpochMs - start.unixEpochMs >= 50) {
    ctx.log.info('cache.v1 wait');
  }
  if (found.status === 'error') {
    ctx.log.info('cache.v1 error');
    return ctx.text('unavailable', { status: 503 });
  }
  if (found.status === 'hit') {
    if (found.text !== expected) {
      ctx.log.info('cache.v1 error');
      return ctx.text('invalid', { status: 502 });
    }
    const checked = await ctx.fetch('https://origin.test/verify', {
      headers: { 'x-access': ctx.req.header('x-access') }
    });
    if (checked.status !== 200) return ctx.text('denied', { status: 403 });
    if (checked.header('x-winner') !== key || checked.header('x-cache-mode') !== 'enabled') {
      return ctx.text('changed', { status: 409 });
    }
    ctx.log.info('cache.v1 hit');
    return ctx.text(found.text, { headers: { 'cache-control': 'private, no-store' } });
  }

  if (found.status === 'miss') ctx.log.info('cache.v1 miss');
  else ctx.log.info('cache.v1 bypass');
  const origin = await ctx.fetch('https://origin.test/value');
  const text = origin.text();
  const verified = await ctx.fetch('https://origin.test/verify', {
    headers: { 'x-access': ctx.req.header('x-access') }
  });
  const invalid = origin.status !== 200 || text !== expected;
  const denied = verified.status !== 200;
  const changed = verified.header('x-winner') !== key || verified.header('x-cache-mode') !== 'enabled';
  if (invalid || denied || changed) {
    if (found.status === 'miss') {
      const released = await cancel(ctx, key, found.claim);
      ctx.log.info('cache.v1 cleanup');
      if (released.status !== 'cancelled') ctx.log.info('cache.v1 cleanup-error');
    }
    if (denied) return ctx.text('denied', { status: 403 });
    if (changed) return ctx.text('changed', { status: 409 });
    ctx.log.info('cache.v1 error');
    return ctx.text('invalid', { status: 502 });
  }
  if (found.status === 'miss') {
    const saved = await fill(ctx, key, found.claim, text, 2);
    if (saved.status !== 'filled') {
      ctx.log.info('cache.v1 error');
      return ctx.text('unavailable', { status: 503 });
    }
    ctx.log.info('cache.v1 fill');
  }
  return ctx.text(text, { headers: { 'cache-control': 'private, no-store' } });
});

export default app;
