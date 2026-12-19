import { Router } from '@pulse-compute/runtime';
import { lookup, fill, cancel } from '@outside/bounded-cache-fixture';

const app = new Router();
app.get('/page', async ctx => {
  const current = await ctx.fetch('https://origin.test/current', {
    headers: { 'x-access': ctx.req.header('x-access') || '' }
  });
  const key = '' + (current.header('x-winner') || '');
  if (current.status !== 200 || !key) return ctx.text('denied', { status: 403 });
  const expected = 'edition·' + key + '·✓';
  if (current.header('x-cache-mode') !== 'enabled') {
    ctx.log.info('cache.wait.v1 bypass');
    const direct = await ctx.fetch('https://origin.test/value');
    const bytes = direct.text();
    if (direct.status !== 200 || bytes !== expected) return ctx.text('invalid', { status: 502 });
    const fresh = await ctx.fetch('https://origin.test/verify', {
      headers: { 'x-access': ctx.req.header('x-access') || '' }
    });
    if (fresh.status !== 200) return ctx.text('denied', { status: 403 });
    if (fresh.header('x-winner') !== key) return ctx.text('changed', { status: 409 });
    return ctx.text(bytes, { headers: { 'cache-control': 'private, no-store' } });
  }

  const found = await lookup(ctx, key);
  if (found.wait === 'ready') ctx.log.info('cache.wait.v1 ready');
  else if (found.wait === 'timeout') ctx.log.info('cache.wait.v1 timeout');
  else if (found.wait === 'skipped') ctx.log.info('cache.wait.v1 skipped');
  else ctx.log.info('cache.wait.v1 failed');
  if (found.cleanupFailed) ctx.log.info('cache.wait.v1 cleanup-failed');

  if (found.status === 'hit') {
    if (found.text !== expected) return ctx.text('invalid', { status: 502 });
    const checked = await ctx.fetch('https://origin.test/verify', {
      headers: { 'x-access': ctx.req.header('x-access') || '' }
    });
    if (checked.status !== 200) return ctx.text('denied', { status: 403 });
    if (checked.header('x-winner') !== key || checked.header('x-cache-mode') !== 'enabled')
      return ctx.text('changed', { status: 409 });
    return ctx.text(found.text, { headers: { 'cache-control': 'private, no-store' } });
  }
  if (found.status === 'miss') {
    const origin = await ctx.fetch('https://origin.test/value');
    const text = origin.text();
    const verified = await ctx.fetch('https://origin.test/verify', {
      headers: { 'x-access': ctx.req.header('x-access') || '' }
    });
    const invalid = origin.status !== 200 || text !== expected;
    const denied = verified.status !== 200;
    const changed = verified.header('x-winner') !== key || verified.header('x-cache-mode') !== 'enabled';
    if (invalid || denied || changed) {
      const released = await cancel(ctx, key, found.claim);
      if (released.cleanupFailed) ctx.log.info('cache.wait.v1 cleanup-failed');
      if (denied) return ctx.text('denied', { status: 403 });
      if (changed) return ctx.text('changed', { status: 409 });
      return ctx.text('invalid', { status: 502 });
    }
    const saved = await fill(ctx, key, found.claim, text, 2);
    if (saved.cleanupFailed) ctx.log.info('cache.wait.v1 cleanup-failed');
    if (saved.status === 'filled')
      return ctx.text(text, { headers: { 'cache-control': 'private, no-store' } });
  }
  if (found.status === 'timeout' || found.status === 'skipped') {
    const action = current.header('x-wait-policy');
    if (action === 'optional') {
      ctx.log.info('cache.wait.v1 omitted');
      return ctx.text('omitted', { headers: { 'cache-control': 'private, no-store' } });
    }
    if (action === 'fallback') {
      // Only this admission-controlled endpoint may read fallback content.
      const alternate = await ctx.fetch('https://origin.test/fallback');
      if (alternate.status === 200) {
        const bytes = alternate.text();
        if (bytes !== expected) return ctx.text('invalid', { status: 502 });
        const fresh = await ctx.fetch('https://origin.test/verify', {
          headers: { 'x-access': ctx.req.header('x-access') || '' }
        });
        if (fresh.status !== 200) return ctx.text('denied', { status: 403 });
        if (fresh.header('x-winner') !== key || fresh.header('x-cache-mode') !== 'enabled'
          || fresh.header('x-wait-policy') !== 'fallback') return ctx.text('changed', { status: 409 });
        ctx.log.info('cache.wait.v1 fallback');
        return ctx.text(bytes, { headers: { 'cache-control': 'private, no-store' } });
      }
    }
  }
  ctx.log.info('cache.wait.v1 unavailable');
  return ctx.text('unavailable', { status: 503, headers: { 'cache-control': 'private, no-store' } });
});
export default app;
