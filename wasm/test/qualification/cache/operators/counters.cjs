'use strict';

// One complete named-endpoint write per call. Never split or retain the input.
const events = ['hit', 'miss', 'wait', 'fill', 'bypass', 'error', 'cleanup', 'cleanup-error'];
const messages = new Map(events.map(event => ['[pulse:info] cache.v1 ' + event + '\n', event]));

function counters() {
  const counts = Object.fromEntries(events.map(name => [name, 0]));
  return {
    observe(message) {
      if (typeof message !== 'string' || message.length > 40) return false;
      const event = messages.get(message);
      if (!event) return false;
      if (counts[event] < 0xffffffff) counts[event]++;
      return true;
    },
    snapshot: () => ({ ...counts })
  };
}
module.exports = { counters };
