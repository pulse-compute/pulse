'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const contract = require('../../packages/contracts/src/provider/host-extension');
const adapter = require('../../../packages/provider-fastly/src/build/host-extensions');
const { create } = require('../../../packages/provider-fastly/src/build/lifecycle');
const { resolveAsc } = require('../../packages/build-support/src/assemblyscript-compile');
const report = '../../packages/cli/src/internal/report/';
const host = require(report + 'host-evidence');
const { compareCapsules, serializeComparison, parseComparison } = require(report + 'comparison');
const { sha256 } = require(report + 'data');
const { createCapsule, parseCapsule, serializeStoredCapsule } = require(report + 'capsule');

// Compile the selected declarations with test-only references so the binary
// carries actual ABI signatures. This module is inspected, never executed.
function compileImports(root, selected) {
  const source = selected.map(s => s.artifact.data.source).join('\n') + `
export function fixture(): i32 {
  return __fixture_lookup(0,0,0,0,0) + __fixture_lookup_get_state(0,0)
    + __fixture_lookup_get_body(0,0,0,0) + __fixture_lookup_transaction_cancel(0)
    + __fixture_lookup_close(0) + __fixture_fill(0,0,0,0);
}`;
  const asc = resolveAsc(path.resolve(__dirname, '../../packages/compiler'));
  fs.writeFileSync(path.join(root, 'fixture.ts'), source);
  const result = spawnSync(asc.executable, [asc.script, 'fixture.ts', '--outFile', 'fixture.wasm'],
    { cwd:root, encoding:'utf8', timeout:30000 });
  assert.equal(result.status,0,result.stderr);
  return fs.readFileSync(path.join(root,'fixture.wasm'));
}

module.exports = function checkCacheReport(template, dir, cli, rehash) {
  const fixture = require('../support/cache-text-fixture.cjs')();
  try {
    const { plan, options } = fixture.compile(`const key = 'PRIVATE_CACHE_KEY' + ctx.req.path;
      const found = await lookup(ctx,key);
      if (found.status === 'miss') {
        const stored = await fill(ctx,key,found.claim,'PRIVATE_CACHE_VALUE',2);
        return ctx.text(stored.status);
      }
      return ctx.text(found.status);`);
    const selected = adapter.select(plan, options);
    const bytes = compileImports(dir,selected);
    const policy = adapter.policy(selected, []);
    const lifecycle = create(plan, options, adapter.hooks(selected));
    const data = { ...adapter.evidence(selected, lifecycle, policy), finalWasmSha256: sha256(bytes),
      observedImports:contract.auditWasm(bytes,policy).observedImports };
    const artifact = template.artifacts.find(a => a.id === template.context.primaryArtifactId);
    // Keep the enclosing report schema from a normal build. Replace its
    // artifact identity and extension inventory with the isolated ABI fixture.
    const capsule = JSON.parse(JSON.stringify(template).replaceAll(artifact.sha256, data.finalWasmSha256));
    const primary = capsule.artifacts.find(a => a.id === capsule.context.primaryArtifactId);
    primary.bytes = bytes.length;
    const captured = host.capture(data,options.realizationArtifacts,primary,bytes);
    assert.throws(() => host.capture(data,options.realizationArtifacts,primary,bytes.subarray(1)),
      {code:'REPORT_HOST_IDENTITY'});
    assert.throws(() => host.capture({...data,service:contract.TERMINAL_SERVICE},options.realizationArtifacts,primary,bytes));
    host.addInventory(capsule,{hostEvidence:captured,plan},primary.evidenceIds,()=>null);
    const stored = serializeStoredCapsule(createCapsule(capsule));
    const replay = parseCapsule(stored);
    assert.equal(parseComparison(serializeComparison(compareCapsules(replay,replay))).sections.length,0);
    assert(compareCapsules(template,replay).sections.some(section => section.collection === 'hostContributions'));
    assert.equal(replay.hostContributions.length,2);
    assert(replay.hostContributions.every(c=>c.service===contract.RETURNING_SERVICE && c.definition.id === 'cache-text.v1'));
    assert.equal(replay.hostAudits[0].observedImports.length,6);
    assert(!stored.includes('PRIVATE_CACHE_'));
    for (const edit of [
      row=>row.target.targetId='another-native', row=>row.implementation='fastly.native.terminal-request-backend.v1',
      row=>row.definition.variants[0].status='changed', row=>row.definition.inputs[0].type='number',
      row=>row.definition.imports[0].parameters[0]='f32', row=>delete row.definition,
      row=>row.operation='unknown', row=>row.service=contract.TERMINAL_SERVICE,
      row=>row.contractId='wrong.owner', row=>row.sourceSha256='0'.repeat(64)
    ]) {
      const c=structuredClone(capsule); edit(c.hostContributions[0]);
      assert.throws(()=>rehash(c),{code:'REPORT_HOST_IDENTITY'});
    }
    const wrong=structuredClone(capsule);
    wrong.hostAudits[0].observedImports[0].parameters=['i64'];
    assert.throws(()=>createCapsule(wrong),{code:'REPORT_HOST_IMPORT'});
    const altered = structuredClone(plan);
    altered.effects[0].result.mode='return';
    assert.throws(()=>host.addInventory(structuredClone(capsule),{hostEvidence:captured,plan:altered},primary.evidenceIds,()=>null),
      {code:'REPORT_HOST_IDENTITY'});
    fs.writeFileSync(path.join(dir,'cache-test.json'),stored);
    const result = cli(dir,['report','--artifact','cache-test.json','--json']);
    assert.equal(result.status,0,result.stderr);
    assert.equal(parseCapsule(result.stdout).evidenceHash.value,replay.evidenceHash.value);
  } finally { fixture.close(); }
};
