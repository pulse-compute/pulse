'use strict';

// Materialize a separate private package, including its own reviewed source.
// The ordinary fixture and its synchronous grant remain independent controls.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const name = '@outside/bounded-cache-fixture';
const wait = Object.freeze({ version: 'bounded-wait.v1', capMs: 150, reserveMs: 250 });

function install(source, dest) {
  const read = file => fs.readFileSync(path.join(source, file), 'utf8');
  const write = (file, value) => fs.writeFileSync(path.join(dest, file), value);
  const json = (file, value) => write(file, JSON.stringify(value, null, 2) + '\n');
  fs.mkdirSync(path.join(dest, 'runtime'), { recursive: true });
  for (const file of ['builder.cjs', 'index.js', 'pulsewasm.manifest.cjs', 'support.as.ts',
    'runtime/fill.as.ts', 'runtime/cancel.as.ts']) write(file, read(file));
  for (const file of ['index.d.ts', 'README.md']) fs.copyFileSync(path.join(__dirname, file), path.join(dest, file));
  json('package.json', { ...JSON.parse(read('package.json')), name });
  const product = JSON.parse(read('pulse.package.json'));
  product.npmPackage = product.authoring.import = product.targets.native.lowerableSubpath = name;
  product.contractId = 'outside.bounded-cache-fixture';
  json('pulse.package.json', product);

  const definitions = structuredClone(require(path.join(source, 'definitions.cjs')));
  const lookup = definitions.lookup;
  lookup.wait = wait;
  lookup.variants.push({ status: 'timeout', fields: [] }, { status: 'skipped', fields: [] });
  const [start] = lookup.imports;
  assert.equal(start.name, 'transaction_lookup');
  start.name = 'transaction_lookup_async';
  lookup.imports.push({ ...start, name: 'cache_busy_handle_wait', parameters: ['i32', 'i32'] },
    { ...start, name: 'close_busy', parameters: ['i32'] });
  write('definitions.cjs', 'module.exports = ' + JSON.stringify(definitions, null, 2) + ';\n');

  // Share key validation, bounded text reader and one-shot claim helpers.
  const original = read('runtime/lookup.as.ts');
  const end = original.indexOf('function __fixture_lookup_run(');
  const reader = original.indexOf('function openHit(');
  assert(reader >= 0 && end > reader, 'Shared lookup helpers changed');
  write('runtime/lookup.as.ts', original.slice(0, end) + fs.readFileSync(path.join(__dirname, 'lookup.as.ts'), 'utf8'));
  return definitions;
}
module.exports = { name, wait, install };
