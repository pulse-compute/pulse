'use strict';

// One complete named-endpoint write per call. Never split or retain the input.
function collector(namespace, events) {
  const messages = new Map(events.map(event => ['[pulse:info] ' + namespace + ' ' + event + '\n', event]));
  const counts = Object.fromEntries(events.map(name => [name, 0]));
  return {
    observe(message) {
      if (typeof message !== 'string' || message.length > 48) return false;
      const event = messages.get(message);
      if (!event) return false;
      if (counts[event] < 0xffffffff) counts[event]++;
      return true;
    },
    snapshot: () => ({ ...counts })
  };
}
const counters = () => collector('cache.v1',
  ['hit', 'miss', 'wait', 'fill', 'bypass', 'error', 'cleanup', 'cleanup-error']);
const waitCounters = () => collector('cache.wait.v1',
  ['ready', 'timeout', 'skipped', 'failed', 'cleanup-failed', 'omitted', 'unavailable', 'fallback', 'bypass']);
module.exports = { counters, waitCounters };
