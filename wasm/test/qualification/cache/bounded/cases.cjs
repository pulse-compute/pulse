'use strict';
const names = { sync: '@outside/cache-fixture', bounded: '@outside/bounded-cache-fixture', sensor: '@outside/instrument' };
const pins = {
  sync: 'd9166014355131a01f010d8872df9695e69706276d13ad4a269b24fe99e5a9ae',
  bounded: '729bc1039ee99e77225902242cbdfb1d1a04ad7b5bf2611918dfd0d2cdfdc63f',
  sensor: '573ecd6afa376762ec6d6a54fbad2496221d150483c28fade88079aad8d8cff0'
};
const wait = { version: 'bounded-wait.v1', capMs: 150, reserveMs: 250 };
const budgets = [2000, 1000];
const variants = ['sync', 'bounded'];
const origin = 'https://origin.test';
const entry = 'px:private:item:audience:html:r';
const access = 'credential-04b-';
const keyFor = id => entry + String(id).padStart(4, '0') + ':v1:utf8';
const content = key => 'edition·' + key + '·✓';
const ordinary = "export default async function handler(ctx){return ctx.text('ordinary response');}";

// The same trusted policy and byte checks on both sides. No follower fallback.
// Fixed response labels are test witnesses, including for successful omissions.
function source(kind) {
  if (kind === 'live' || kind === 'prepared') return require('./routes.cjs').route(kind);
  if (kind === 'absent') return ordinary;
  if (kind === 'unused') return "import {lookup} from '" + names.bounded + "';" + ordinary;
  if (kind === 'sensor') return `import {observe} from '${names.sensor}';
    export default async function handler(ctx) {
      const v = await observe(ctx, 7);
      return ctx.text(v.status);
    }`;
  const policy = stage => `ctx.fetch('${origin}/${stage}', { headers: { 'x-access': ctx.req.header('x-access') || '' } })`;
  const soft = kind === 'sync' ? '' : ['timeout','skipped'].map(status => `
    if (found.status === '${status}') {
      if (current.header('x-wait-policy') === 'optional')
        return ctx.text('omitted', { headers: { 'x-result': '${status}', 'cache-control': 'private, no-store' } });
      return ctx.text('unavailable', { status: 503, headers: { 'x-result': '${status}', 'cache-control': 'private, no-store' } });
    }`).join('');
  return `import { Router } from '@pulse-compute/runtime';
import { lookup, fill, cancel } from '${names[kind]}';
const app = new Router();
app.get('/page', async ctx => {
  const current = await ${policy('current')};
  const key = '' + (current.header('x-winner') || '');
  if (current.status !== 200 || !key) return ctx.text('denied', { status: 403 });
  const expected = 'edition·' + key + '·✓';
  if (current.header('x-cache-mode') !== 'enabled') {
    const direct = await ctx.fetch('${origin}/value');
    const bytes = direct.text();
    if (direct.status !== 200 || bytes !== expected) return ctx.text('invalid', { status: 502 });
    const fresh = await ${policy('verify')};
    if (fresh.status !== 200) return ctx.text('denied', { status: 403 });
    if (fresh.header('x-winner') !== key) return ctx.text('changed', { status: 409 });
    return ctx.text(bytes, { headers: { 'x-result': 'bypass', 'cache-control': 'private, no-store' } });
  }
  const found = await lookup(ctx, key);
  if (found.status === 'hit') {
    if (found.text !== expected) return ctx.text('invalid', { status: 502 });
    const check = await ${policy('verify')};
    if (check.status !== 200) return ctx.text('denied', { status: 403 });
    if (check.header('x-winner') !== key || check.header('x-cache-mode') !== 'enabled')
      return ctx.text('changed', { status: 409 });
    return ctx.text(found.text, { headers: { 'x-result': 'hit', 'cache-control': 'private, no-store' } });
  }
  ${soft}
  if (found.status !== 'miss') return ctx.text('failed', { status: 503 });
  const value = await ctx.fetch('${origin}/value');
  const text = value.text();
  const verified = await ${policy('verify')};
  const invalid = value.status !== 200 || text !== expected;
  const denied = verified.status !== 200;
  const changed = verified.header('x-winner') !== key || verified.header('x-cache-mode') !== 'enabled';
  if (invalid || denied || changed) {
    const released = await cancel(ctx, key, found.claim);
    if (denied) return ctx.text('denied', { status: 403 });
    if (changed) return ctx.text('changed', { status: 409 });
    return ctx.text('invalid', { status: 502 });
  }
  const saved = await fill(ctx, key, found.claim, text, 30);
  if (saved.status !== 'filled') return ctx.text('failed', { status: 503 });
  return ctx.text(text, { headers: { 'x-result': 'filled', 'cache-control': 'private, no-store' } });
});
export default app;`;
}

function config(kind, budget, grant = pins[kind]) {
  const fastly = !budget ? { bindings: { backends: { edge: 'terminal_origin' } }, build: { name: 'terminal-qualification' } }
    : { maxDurationMs: budget, bindings: { returningSha256: grant,
      ...(kind === 'sensor' ? {} : { backends: { [origin]: 'origin' } }) }, build: { name: 'bounded-proof' } };
  const profile = { host: 'fastly', target: 'native', outDir: 'out', fastly };
  return "import {defineConfig} from '@pulse-compute/pulse';export default defineConfig((scope)=> (" +
    JSON.stringify({ pulse: { entry: 'app.ts', defaultProfile: 'local', strict: true }, local: profile }) + "));";
}
module.exports = { wait, names, pins, budgets, variants, origin, entry, access, keyFor, content, source, config };
