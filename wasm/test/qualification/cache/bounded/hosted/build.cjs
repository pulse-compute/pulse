'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { root, hash, sha } = require('../../hosted/build.cjs');
const { source, pins, origin, budgets } = require('../cases.cjs');
const digest = '4e6f51f2057e96b9c385110d6f0686483bcad4c11c47d8686627a9cfafd237b7';
const tree = '0ae65c826e237c722d794e4c59f7eafeb06ce4b9';
const roles = { simple:'sync', transaction:'bounded', prepared:'probe', live:'live' };

function probe(budget, dir, isolate=false) {
  const fx = require('../../../../support/cache-text-fixture.cjs')(require('../../../../fixtures/returning-cache-bounded/create.cjs'));
  try {
    const platform = require(path.join(root,'packages/provider-fastly/src/build/native-platform-capabilities'));
    const { plan, options } = fx.compileSource(source('bounded'));
    const bindings = { backends: { [origin]: 'origin' }, returningSha256: pins.bounded };
    let code = platform.generateFastlyNativePlatformCapabilitiesAssemblyScript(plan,
      { ...options, bindings, maxDurationMs: budget }).source;
    // Guard every insertion against generator drift. Never modify the provider,
    // the reviewed grant, or any retained candidate binary.
    function mark(anchor, before, after = '') {
      assert.equal(code.split(anchor).length, 2, 'Probe site changed: ' + anchor);
      code = code.replace(anchor, before + anchor + after);
    }
    mark('const startNs = __request_clock();', '', ' probeStart = startNs;');
    mark('const canStart = __pulse_returning_prepare_wait(150, 250)', `
      if (a0.text.includes(":revoke:")) {
        const parts = __pulse_fastly_request_header_text("x-access").split(".")
        if (parts.length == 3 && parts[2] == "01" && parts[1].length == 4 && a0.text.includes(":p"+parts[1]+":"))
          signal = __pulse_fastly_request_header_text("x-access")
      }
      dispatch = __request_last_clock - probeStart
      `);
    mark('const outcome = pulseReturningWait(pending)', 'observePending(pending)\n  ');
    mark('const status = __request_select(changetype<usize>(__pulse_returning_handles)', 'enter = __request_last_clock - probeStart; granted = ticks\n  ');
    mark('__pulse_returning_handles[0] = -1', 'wake = stamp()\n  ');
    mark('const closed = pulseReturningCleanup(__fixture_lookup_close_busy(pending))', '', '\n    releaseAt = stamp(); transfer = 1');
    mark('if (__fixture_lookup_cache_busy_handle_wait(pending, ptr+16) != 0) return failure("lookup")', '', '\n  releaseAt = stamp(); transfer = 2');
    mark('__pulse_returning_result = result\n  __pulse_fastly_ready_effect', 'if (dispatch >= 0 && settled < 0) settled = stamp()\n  ');
    mark('if (__pulse_returning_delivering) __pulse_returning_clear()', 'if (accepted && __pulse_returning_delivering && delivered < 0) delivered = stamp()\n  ');
    mark('return fastly_http_resp_send_downstream(responseHandle, bodyHandle, 0)', 'recordProbe(responseHandle); ');
    if (isolate) require('./isolation/phases.cjs')(mark);
    const src = path.join(dir, 'probe-' + budget + '.ts'), file = src + '.wasm';
    fs.writeFileSync(src, code + '\n' + fs.readFileSync(path.join(__dirname, 'probe.as.ts'), 'utf8'));
    if (isolate) fs.appendFileSync(src, '\n'+fs.readFileSync(path.join(__dirname,'isolation/phases.as.ts'),'utf8'));
    execFileSync(process.execPath, [path.join(root,'wasm/packages/compiler/node_modules/assemblyscript/bin/asc.js'),
      path.basename(src),'--outFile',file,'--runtime','stub','--noAssert','--optimize',
      '--use','abort=probe-' + budget + '/__pulse_fastly_abort'], { cwd:dir, timeout: 90000 });
    return { file, sha256: sha(file), sourceSha256: sha(src) };
  } finally { fx.close(); }
}

function build(bundle, dir, isolate=false) {
  const receipt = require('../verify.cjs')(bundle, digest);
  assert.equal(receipt.candidate.sourceTree, tree);
  const inputs = { digest, source: receipt.candidate, roles, files: {}, versions: {},
    control: randomBytes(24).toString('hex'), access: randomBytes(24).toString('hex') };
  for (const budget of budgets) {
    const group = inputs.versions[budget] = {};
    for (const [role,kind] of Object.entries(roles)) {
      if (kind === 'probe') group[role] = probe(budget,dir,isolate);
      else {
        const a = receipt.artifacts.find(a => a.id === kind + '-' + budget);
        group[role] = { file: path.resolve(bundle,a.file), sha256: a.sha256 };
      }
    }
  }
  Object.assign(inputs.files,inputs.versions[2000]);
  fs.copyFileSync(path.join(__dirname,"protocol.mjs"),path.join(dir,"protocol.mjs"));
  const matrix = isolate==='matrix';
  if (matrix) {
    inputs.launch=true;
    fs.mkdirSync(path.join(dir,'matrix'));
    for (const name of ['schedule.mjs','matrix/experiment.mjs','matrix/driver.mjs'])
      fs.copyFileSync(path.join(__dirname,name),path.join(dir,name));
  } else if (isolate) {
    fs.mkdirSync(path.join(dir,'isolation'));
    for (const name of ['plan.mjs','experiment.mjs'])
      fs.copyFileSync(path.join(__dirname,'isolation',name),path.join(dir,'isolation',name));
  }
  for (const role of ['driver','origin']) {
    const src = path.join(dir, role+'.js'), file = src+'.wasm';
    const helper = isolate && role==='origin' ? (matrix?'matrix':'isolation')+'/origin.js' : role+'.js';
    let text = fs.readFileSync(path.join(__dirname,helper),'utf8');
    if (matrix && role==='driver') {
      assert.equal(text.split('./protocol.mjs').length,2);
      assert.equal(text.split("'1001','interrupt'").length,2);
      text=text.replace('./protocol.mjs','./matrix/driver.mjs')
        .replace("'1001','interrupt'","'1001','readiness','interrupt'");
    } else if (isolate && role==='driver') {
      for (const [anchor,next] of [['./protocol.mjs','./isolation/experiment.mjs'],
        ["'prompt','slow'","'owner','prompt','slow'"]]) {
        assert.equal(text.split(anchor).length,2,'Driver site changed: '+anchor);
        text=text.replace(anchor,next);
      }
    }
    fs.writeFileSync(src,text
      .replaceAll('CONTROL_SHA256',hash(inputs.control)).replaceAll('ACCESS_SHA256',hash(inputs.access)));
    execFileSync(process.execPath, [path.join(root,'packages/provider-fastly/node_modules/@fastly/js-compute/dist/cli/js-compute-runtime-cli.js'),
      '--exclude-sources',src,file], { cwd:dir, timeout:120000, env:{PATH:process.env.PATH,HOME:process.env.HOME} });
    inputs.files[role] = { file, sha256:sha(file) };
  }
  return inputs;
}
module.exports = { build, probe, digest, roles };
