'use strict';

function record(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new TypeError('Invalid Node admission record.');
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || (fields && !fields.includes(key)) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value')) throw new TypeError('Node admission records require known data properties.');
  }
}
function normalizeAdmission(value, total) {
  if (value === undefined) return undefined;
  record(value, ['partitions', 'defaultPartition', 'routes']);
  record(value.partitions);
  const partitions = Object.entries(value.partitions);
  if (partitions.length < 1 || partitions.length > 32) throw new TypeError('Node admission requires 1–32 partitions.');
  let sum = 0;
  for (const [name, limit] of partitions) {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(name) || !Number.isSafeInteger(limit) || limit < 1 || limit > 65536) throw new TypeError('Invalid Node admission partition name or limit.');
    sum += limit;
  }
  const names = new Set(partitions.map(([name]) => name));
  if (sum !== total) throw new TypeError('Node admission partition limits must sum to maxConcurrentRequests.');
  if (!names.has(value.defaultPartition)) throw new TypeError('Unknown Node admission default partition.');
  if (!Array.isArray(value.routes) || value.routes.length > 128) throw new TypeError('Node admission requires at most 128 routes.');
  const seen = new Set(), routes = [];
  // Read descriptors so sparse arrays/accessors cannot silently change routing.
  for (let i = 0; i < value.routes.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value.routes, String(i));
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new TypeError('Node admission routes require data entries.');
    const route = descriptor.value;
    record(route, ['partition', 'pathPrefix', 'method']);
    if (!names.has(route.partition)) throw new TypeError('Unknown Node admission route partition.');
    const prefix = route.pathPrefix, method = route.method;
    if (typeof prefix !== 'string' || prefix.length > 256 || !prefix.startsWith('/') || prefix.startsWith('//') || prefix.includes('?') || prefix.includes('#') || (prefix !== '/' && prefix.endsWith('/')) || new URL(prefix, 'http://admission.invalid').pathname !== prefix) throw new TypeError('Invalid Node admission path prefix.');
    if (method !== undefined && (typeof method !== 'string' || !/^[A-Z]{1,32}$/.test(method))) throw new TypeError('Invalid Node admission method.');
    const key = (method || '*') + ' ' + prefix;
    if (seen.has(key)) throw new TypeError('Duplicate Node admission route.');
    seen.add(key); routes.push(Object.freeze({ partition: route.partition, pathPrefix: prefix, ...(method === undefined ? {} : { method }) }));
  }
  routes.sort((a, b) => b.pathPrefix.length - a.pathPrefix.length || Number(b.method !== undefined) - Number(a.method !== undefined));
  return Object.freeze({ partitions: Object.freeze(Object.fromEntries(partitions)), defaultPartition: value.defaultPartition, routes: Object.freeze(routes) });
}
function selectAdmissionPartition(admission, method, pathname) {
  for (const route of admission.routes) {
    if (route.method !== undefined && route.method !== method) continue;
    if (route.pathPrefix === '/' || pathname === route.pathPrefix || pathname.startsWith(route.pathPrefix + '/')) return route.partition;
  }
  return admission.defaultPartition;
}
module.exports = { normalizeAdmission, selectAdmissionPartition };
