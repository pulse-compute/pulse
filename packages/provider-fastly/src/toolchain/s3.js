'use strict';
const { normalizeBinding, namePattern, normalizeBodyOptions, normalizePutTextOptions, normalizePutOptions } = require('@pulse-compute/s3/provider');
// Opt in per logical binding. Keep the existing timeout as the signed GET
// allocation. No default reserve can stand in for measured application costs.
function normalizeReadBudget(value, timeoutMs) {
  const fields = ['verifyMs', 'finalMs', 'sendMs', 'settleMs'];
  if (!Number.isInteger(timeoutMs) || !value || typeof value !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).length !== fields.length || fields.some(name => {
        const field = Object.getOwnPropertyDescriptor(value, name);
        return !field?.enumerable || !Number.isInteger(field.value) || field.value < 1 || field.value > 30000;
      })) throw new TypeError('Fastly S3 readBudget requires explicit timeoutMs and positive integer verifyMs, finalMs, sendMs and settleMs (1–30000).');
  return Object.freeze({ ...value });
}

function normalizeFastlyS3(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw new TypeError('Fastly S3 bindings must be a map.');
  for (const key of Reflect.ownKeys(input)) {
    const field = Object.getOwnPropertyDescriptor(input, key);
    if (typeof key !== 'string' || !field.enumerable || !Object.hasOwn(field, 'value')) throw new TypeError('Fastly S3 bindings require data properties.');
  }
  return Object.freeze(Object.fromEntries(Object.entries(input).map(([name, value]) => {
    if (!namePattern.test(name) || !value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
      || Reflect.ownKeys(value).some((key) => { const field = Object.getOwnPropertyDescriptor(value, key); return typeof key !== 'string' || !field.enumerable || !Object.hasOwn(field, 'value'); })) throw new TypeError('Fastly S3 binding is invalid.');
    const { backend, readBudget, ...binding } = value;
    if (typeof backend !== 'string' || !namePattern.test(backend)) throw new TypeError('Fastly S3 requires a named static backend.');
    const budget = Object.hasOwn(value, 'readBudget') ? { readBudget: normalizeReadBudget(readBudget, binding.timeoutMs) } : {};
    return [name, Object.freeze({ ...normalizeBinding(binding), backend, ...budget })];
  })));
}
function resolveFastlyS3(effects, input) {
  const configured = normalizeFastlyS3(input);
  return Object.freeze(effects.flatMap((effect, index) => {
    if (!['s3.head', 's3.getText', 's3.putText', 's3.getBody', 's3.list', 's3.delete', 's3.putBody', 's3.copyObject', 's3.readPrefix', 's3.signUpload'].includes(effect.kind)) return [];
    const name = effect.resource && effect.resource.binding;
    if (!Object.hasOwn(configured, name)) throw new TypeError('The required Fastly S3 binding is missing.');
    if (configured[name].readBudget && effect.kind !== 's3.getText')
      throw new TypeError('Fastly S3 readBudget requires a dedicated getText binding.');
    if (effect.kind === 's3.signUpload' && !configured[name].signedUploadPrefix) throw new TypeError('S3 signUpload requires signedUploadPrefix on its binding.');
    if (effect.kind === 's3.putBody' && !configured[name].maxUploadBytes) throw new TypeError('S3 putBody requires maxUploadBytes on its binding.');
    const project = keys => Object.fromEntries(keys.filter(key => effect.payload?.[key] !== undefined).map(key => [key, effect.payload[key]]));
    let options = {};
    if (effect.operation === 'getBody') options = normalizeBodyOptions(project(['method', 'range', 'ifNoneMatch']));
    if (effect.operation === 'putText') options = normalizePutTextOptions(project(['contentType', 'ifNoneMatch']));
    if (effect.operation === 'putBody') options = normalizePutOptions(project(['contentType', 'ifNoneMatch']), 'application/octet-stream');
    return [Object.freeze({ index, ...configured[name], contentType: '', ...options })];
  }));
}
module.exports = { normalizeFastlyS3, resolveFastlyS3 };
