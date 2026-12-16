import type { PulseContext } from '@pulse-compute/runtime';
import { lookup, fill } from '@outside/bounded-cache-fixture';

// A public page with a precomputed, optional highlight.
export default async function handler(ctx: PulseContext) {
  const key = 'public:v1:en:home:highlight:text:small:r1';
  const found = await lookup(ctx, key);
  if (found.status === 'timeout' || found.status === 'skipped') return ctx.text('Home');
  if (found.status === 'hit') {
    if (found.text !== 'Featured') return ctx.text('Invalid value', { status: 502 });
    return ctx.text('Home / ' + found.text);
  }
  if (found.status === 'miss') {
    const saved = await fill(ctx, key, found.claim, 'Featured', 30);
    if (saved.status === 'filled') return ctx.text('Home / Featured');
  }
  return ctx.text('Unavailable', { status: 503 });
}
