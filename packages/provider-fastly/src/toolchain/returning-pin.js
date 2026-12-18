'use strict';

function normalizeReturningPin(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value))
    throw Object.assign(new TypeError('Returning execution requires a lowercase SHA-256 pin.'), { code: 'PULSE_HOST_EXTENSION_BINDING' });
  return value;
}

module.exports = { normalizeReturningPin };
