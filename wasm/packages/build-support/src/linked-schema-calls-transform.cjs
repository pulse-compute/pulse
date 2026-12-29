'use strict';
const { createHash } = require('node:crypto');

// Guest-linked primaries may not contain call_indirect. json-as 1.5.0 reaches it
// only to serialize a registered @json struct held in a JSON.Value. Pulse codecs
// store null, bool, f64, string, JSON.Arr and JSON.Obj values, never a struct, so
// that arm is dead. Trap there instead of admitting indirect calls in the audit.
// See the adjacent upstream patch. Never edit an installation.
const sites = new Map([
  ['json-as/assembly/index', 'f2c731532764d041098120a0012f8cd024774a80b4ff1c3758c30b805943a339'],
  ['json-as/assembly/serialize/index/arbitrary', '6acf44466cf1e1f923b101f20f70de7fe408a48f0b8f089996f6a9ba03d34a2a']
]);

function indirectCalls(root) {
  const found = [], seen = new Set(), pending = [root];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (node.expression?.text === 'call_indirect' && Array.isArray(node.args)) found.push(node);
    // A range points back at its whole source; it holds no child expression.
    for (const [key, value] of Object.entries(node)) if (key !== 'range') pending.push(value);
  }
  return found;
}

module.exports = class LinkedSchemaCallsTransform {
  afterParse(parser) {
    for (const [site, sourceSha256] of sites) {
      const sources = parser.sources.filter(source => source.internalPath.replace(/\.ts$/, '').endsWith(site));
      if (sources.length !== 1 || createHash('sha256').update(sources[0].text).digest('hex') !== sourceSha256) {
        throw new Error(`Pulse linked schema patch requires the pinned json-as 1.5.0 ${site}.ts source; review the dependency before rebuilding.`);
      }
      const calls = indirectCalls(sources[0].statements);
      if (calls.length !== 1) throw new Error('Pulse linked schema patch encountered an unexpected AssemblyScript AST.');
      const [call] = calls;
      call.expression.text = 'unreachable';
      call.typeArguments = null;
      call.args = [];
    }
  }
};
