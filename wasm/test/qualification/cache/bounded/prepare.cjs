'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepare } = require('../../terminal/prepare.cjs');
const { hash, load } = require('../../terminal/bundle.cjs');
const { install } = require('../prepare.cjs');
const { candidateIdentity } = require('../../../../../scripts/release-feature-acceptance.cjs');
const repo = path.resolve(__dirname, '../../../../..');

function stage(source, dir) {
  const bounded = path.join(dir, 'bounded'), instrument = path.join(dir, 'sensor');
  require('../../../fixtures/returning-cache-bounded/create.cjs').install(source, bounded);
  const fx = require('../../../support/returning-sensor.cjs').sensor();
  try { fs.cpSync(fx.pkg, instrument, { recursive: true }); }
  finally { fx.close(); }
  return [source, bounded, instrument];
}
const files = ['worker.cjs', 'cases.cjs', 'matrix.cjs', 'injected.cjs', 'replay.cjs'];

async function main(output) {
  assert.equal(process.argv.length, 3, 'Supply a fresh output directory outside the checkout');
  output = path.resolve(output);
  const parent = fs.realpathSync(path.dirname(output));
  assert(parent !== repo && !parent.startsWith(repo + path.sep));
  fs.mkdirSync(output);
  const terminal = path.join(output, 'terminal');
  await prepare(terminal);
  const { data, sha256 } = load(terminal);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-bounded-'));
  let results;
  try {
    assert(!fs.realpathSync(tmp).startsWith(repo + path.sep));
    results = await install(terminal, output, tmp, { stage, timeout: 600000,
      files: ['local.cjs', 'routes.cjs', ...files.map(file => 'bounded/' + file)] });
    assert.deepEqual(candidateIdentity(repo), data.candidate);
    assert.equal(load(terminal).sha256, sha256);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  const receipt = { version: 'pulse.bounded-installed.v1', status: 'passed', candidate: data.candidate,
    node: process.version, terminalSha256: sha256, packages: data.packages, consumerRemoved: !fs.existsSync(tmp), ...results };
  const bytes = Buffer.from(JSON.stringify(receipt, null, 2) + '\n');
  fs.writeFileSync(path.join(output, 'receipt.json'), bytes);
  require('./verify.cjs')(output, hash(bytes));
  console.log(JSON.stringify({ status: 'passed', sha256: hash(bytes) }));
}
if (require.main === module) main(process.argv[2]).catch(e => {
  console.error(e.message, e.stderr?.slice(-3000) || '');
  process.exitCode = 1;
});
