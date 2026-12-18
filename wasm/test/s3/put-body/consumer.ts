import { Pulse } from '@pulse-compute/pulse';
import { s3 } from '@pulse-compute/s3';

const app = new Pulse({auto: true});
app.post('/', async ctx => {
  const permission = await ctx.secret.get('AUTHORIZE');
  if (permission !== 'allowed') return ctx.text('denied', {status: 403});
  const key = ctx.req.header('x-object-key');
  const result = await s3.putBody(ctx, 'objects', key, ctx.req.body());
  return ctx.json(result);
});
export default app;
