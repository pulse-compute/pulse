import type { PulseContext } from '@pulse-compute/runtime';
import { lookup, fill } from '@outside/bounded-cache-fixture';

// The same public revision is the entire response here.
export default async function handler(ctx: PulseContext) {
  const key = 'public:v1:en:home:highlight:text:small:r1';
  const found = await lookup(ctx, key);
  if (found.status === 'hit') {
    if (found.text !== 'Featured') return ctx.text('Invalid value', { status: 502 });
    return ctx.text(found.text);
  }
  if (found.status === 'miss') {
    const saved = await fill(ctx, key, found.claim, 'Featured', 30);
    if (saved.status === 'filled') return ctx.text('Featured');
  }
  return ctx.text('Unavailable', { status: 503 });
}
