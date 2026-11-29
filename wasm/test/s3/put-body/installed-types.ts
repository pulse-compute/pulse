import { s3, type S3PutBodyResult } from '@pulse-compute/s3';
import type { PulseContext } from '@pulse-compute/runtime';

export async function upload(ctx: PulseContext, key: string) {
  const result: S3PutBodyResult = await s3.putBody(ctx, 'objects', key, ctx.req.body());
  if (result.status === 'stored') return result.byteLength;
  // @ts-expect-error only opaque request input is admitted
  await s3.putBody(ctx, 'objects', key, new Uint8Array(1));
  // @ts-expect-error a request-owned upload cannot be grouped
  await ctx.parallel({ put: s3.putBody(ctx, 'objects', key, ctx.req.body()) });
  return result.reason;
}
