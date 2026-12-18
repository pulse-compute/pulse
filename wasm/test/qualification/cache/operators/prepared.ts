import { Router } from '@pulse-compute/runtime';

const app = new Router();
app.get('/page', async ctx => {
  const current = await ctx.fetch('https://origin.test/current', {
    headers: { 'x-access': ctx.req.header('x-access') || '' }
  });
  const key = '' + (current.header('x-winner') || '');
  if (current.status !== 200 || !key) return ctx.text('denied', { status: 403 });
  const direct = await ctx.fetch('https://origin.test/value');
  const bytes = direct.text();
  if (direct.status !== 200 || bytes !== 'edition·' + key + '·✓') return ctx.text('invalid', { status: 502 });
  const fresh = await ctx.fetch('https://origin.test/verify', {
    headers: { 'x-access': ctx.req.header('x-access') || '' }
  });
  if (fresh.status !== 200) return ctx.text('denied', { status: 403 });
  if (fresh.header('x-winner') !== key) return ctx.text('changed', { status: 409 });
  return ctx.text(bytes, { headers: { 'cache-control': 'private, no-store' } });
});
export default app;
