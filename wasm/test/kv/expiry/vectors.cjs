'use strict';

const seconds = [1, 60, 600, 900, 3600, 28800, 0xffffffff];
const invalid = [0, -0, -1, 0.5, 1.1, 0x100000000, Number.MAX_SAFE_INTEGER + 1,
  NaN, Infinity, -Infinity, undefined, null, '60', true, 60n, [], {}, new Number(60)];
const malformed = [undefined, null, 60, [], {}, { ttlMs: 60 }, { ttl: 60, extra: true },
  { ttl: 60, [Symbol()]: 1 }, Object.create({ ttl: 60 }), Object.defineProperty({}, 'ttl', { value: 60 }),
  { get ttl() { throw new Error('Unexpected accessor execution'); } }];

module.exports = { seconds, invalid, malformed };
