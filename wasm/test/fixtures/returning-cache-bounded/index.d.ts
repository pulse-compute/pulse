declare const brand: unique symbol;
type Claim = string & { readonly [brand]: true };
type Bypass = { status: 'bypass', reason: 'disabled' | 'stale' | 'unavailable' | 'too-large' };
type Failure = { status: 'error', code: 'key' | 'ttl' | 'utf8' | 'claim' | 'budget' | 'lookup' | 'state'
  | 'read' | 'insert' | 'write' | 'cancel' | 'close', outcome: 'not-written' | 'committed' | 'unknown' };
export function lookup(ctx: object, key: string): Promise<
  { status: 'hit', text: string } | { status: 'miss', claim: Claim } |
  { status: 'timeout' } | { status: 'skipped' } | Bypass | Failure>;
export function fill(ctx: object, key: string, claim: Claim, text: string, ttlSeconds: number):
  Promise<{ status: 'filled' } | Bypass | Failure>;
export function cancel(ctx: object, key: string, claim: Claim): Promise<{ status: 'cancelled' } | Failure>;
