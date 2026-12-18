'use strict';

// Separate opt-in package build. Keep the existing bounded fixture and grant
// byte-identical. Only closed scalar facts can reach the caller.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const bounded = require('./create.cjs');

function install(source, dest) {
  const definitions = bounded.install(source, dest);
  const read = file => fs.readFileSync(path.join(dest, file), 'utf8');
  const write = (file, value) => fs.writeFileSync(path.join(dest, file), value);
  const values = ['ready', 'timeout', 'skipped', 'failed'];
  for (const [op, def] of Object.entries(definitions)) {
    // The base package shares error and bypass variants across operations.
    def.variants = def.variants.map(variant => {
      const fields = [...variant.fields, { name: 'cleanupFailed', type: 'boolean' }];
      if (op === 'lookup') fields.push({ name: 'wait', type: 'string', values });
      return { ...variant, fields };
    });
    const file = 'runtime/' + op + '.as.ts';
    const entry = '__fixture_' + op + '_run';
    const params = def.inputs.map(i => i.name + ': ' + (i.type === 'number' ? 'f64' : 'string')).join(', ');
    const args = def.inputs.map(i => i.name).join(', ');
    let code = read(file);
    assert(code.includes('function ' + entry + '('));
    code = code.replace('function ' + entry + '(', 'function observed_' + op + '(');
    const cleanup = '.flag("cleanupFailed", pulse_fastly_returning_cleanup_failed() != 0)';
    if (op === 'lookup') {
      const call = 'const outcome = pulseReturningWait(pending)';
      assert(code.includes(call) && code.includes('function __fixture_lookup_skip('));
      code = code.replace(call, call + '\n  observedWait = outcome')
        .replace('function __fixture_lookup_skip(', 'function observedSkip(');
      code += `
let observedWait: string = "failed"
function __fixture_lookup_skip(): PulseResult {
  return observedSkip().text("wait", "skipped")${cleanup}
}
function __fixture_lookup_run(key: string): PulseResult {
  observedWait = "failed"
  const result = observed_lookup(key)
  const wait = observedWait == "ready" || observedWait == "timeout" || observedWait == "skipped" ? observedWait : "failed"
  return result.text("wait", wait)${cleanup}
}
`;
    } else {
      code += `
function ${entry}(${params}): PulseResult {
  return observed_${op}(${args})${cleanup}
}
`;
    }
    write(file, code);
  }
  write('definitions.cjs', 'module.exports = ' + JSON.stringify(definitions, null, 2) + ';\n');
  write('base.d.ts', read('index.d.ts'));
  write('index.d.ts', `import type * as Base from './base';
type Observed<F extends (...args: any[]) => unknown, Facts = {}> =
  (...args: Parameters<F>) => Promise<Awaited<ReturnType<F>> & { cleanupFailed: boolean } & Facts>;
export const lookup: Observed<typeof Base.lookup, { wait: ${values.map(v => JSON.stringify(v)).join(' | ')} }>;
export const fill: Observed<typeof Base.fill>;
export const cancel: Observed<typeof Base.cancel>;
`);
}
module.exports = { ...bounded, install };
