'use strict';

// Historical negative control. Run against the pinned pre-CACHE-01 checkout,
// passing the transaction build's demo/dist directory. Never execute its JS.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
assert.equal(process.argv.length, 4, 'Usage: node probe.cjs BASE_CHECKOUT TRANSACTION_DIST');
const root = path.resolve(process.argv[2]);
const dist = path.resolve(process.argv[3]);
const contract = require(path.join(root, 'wasm/packages/contracts/src/provider/host-extension.js'));
const provider = require(path.join(root, 'packages/provider-fastly/src/build/host-extensions.js'));
const { parseCapsule } = require(path.join(root, 'wasm/packages/cli/src/internal/report/capsule.js'));
const read = file => fs.readFileSync(path.join(dist, file), 'utf8');
const artifacts = JSON.parse(read('package-artifacts.json')).filter(row => row.kind === 'host-extension');
const plan = JSON.parse(read('canonical-native-plan.json'));
const manifest = JSON.parse(read('fastly-native-manifest.json')).hostExtensions;
const wasm = fs.readFileSync(path.join(dist, 'bin/main.wasm'));
assert.equal(createHash('sha256').update(wasm).digest('hex'), manifest.finalWasmSha256);
assert.deepEqual(artifacts.map(row => row.data.operation).sort(), ['cacheGet', 'cachePut']);
assert.deepEqual(provider.ADMISSION.services, ['terminal-request-backend.v1']);
for (const service of ['cache-text.spike', 'cache-text.v1']) {
  assert.throws(() => contract.normalizeAdmission({ ...provider.ADMISSION,
    services: [...provider.ADMISSION.services, service] }), { code: 'PULSE_HOST_EXTENSION_PROTOCOL' });
}
for (const artifact of artifacts) {
  assert.equal(artifact.data.service, 'cache-text.spike');
  assert.throws(() => contract.normalizeContribution(artifact), { code: 'PULSE_HOST_EXTENSION_PROTOCOL' });
}
assert.throws(() => provider.select(plan, { realizationArtifacts: artifacts }),
  { code: 'PULSE_HOST_EXTENSION_PLACEMENT' });
assert.throws(() => contract.auditWasm(wasm, manifest.importPolicy),
  { code: 'PULSE_HOST_EXTENSION_IMPORT' });
assert.throws(() => parseCapsule(read('pulse-report-inventory.json')), { code: 'REPORT_HOST_IDENTITY' });
console.log('CACHE-00 terminal-only controls passed for', manifest.finalWasmSha256);
