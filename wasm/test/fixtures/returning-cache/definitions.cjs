'use strict';

const input = name => ({ name, type: 'string' });
const variant = (status, ...fields) => ({ status, fields });
const abi = (name, count) => ({ module: 'fastly_cache', name, parameters: Array(count).fill('i32'), results: ['i32'] });
const key = input('key');
const claim = { ...input('claim'), from: 'lookup', field: 'claim' };
const bypass = variant('bypass', { ...input('reason'), values: ['disabled','stale','unavailable','too-large'] });
const error = variant('error', { ...input('code'), values: ['key','ttl','utf8','claim','budget','lookup','state',
  'read','insert','write','cancel','close'] }, { ...input('outcome'), values: ['not-written','committed','unknown'] });
const id = 'cache-text.v1';
module.exports = {
  lookup: { id, operation: 'lookup', inputs: [key],
    variants: [variant('hit', input('text')), variant('miss', input('claim')), bypass, error],
    imports: [abi('transaction_lookup',5), abi('get_state',2), abi('get_body',4), abi('transaction_cancel',1), abi('close',1)] },
  fill: { id, operation: 'fill', inputs: [key, claim, input('text'), { name: 'ttlSeconds', type: 'number' }],
    variants: [variant('filled'), bypass, error], imports: [abi('transaction_insert',4)] },
  cancel: { id, operation: 'cancel', inputs: [key, claim],
    variants: [variant('cancelled'), error], imports: [abi('transaction_cancel',1)] }
};
