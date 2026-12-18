'use strict';
const path = require('node:path');
const fs = require('node:fs');
const {root} = require('./build.cjs');
const cli = require(path.join(root,'packages/provider-fastly/src/testing/fastly-cli.js'));

async function launch(file,backend) {
  const launcher = cli.inspectFastlyComputeLauncher({viceroyBinary:process.env.PULSE_VICEROY_BIN,required:true});
  const packageRoot = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'cache-replay-'));
  const manifestFile = path.join(packageRoot,'fastly.toml');
  const config = backend?{backends:{origin:{url:backend,useSni:false}}}:{kvStores:{receipts:{}}};
  fs.writeFileSync(manifestFile,cli.renderFastlyLocalConfig({name:'rehearsal',...config}));
  try {
    const service = await cli.startFastlyComputeServe({launcher,packageRoot,manifestFile,wasmFile:file});
    return {service,async close() {
      await service.stop();
      fs.rmSync(packageRoot,{recursive:true,force:true});
    }};
  } catch (error) {
    fs.rmSync(packageRoot,{recursive:true,force:true});
    throw error;
  }
}
module.exports = {launch};

async function rehearse(config,report,save) {
  const {roles,matrix,controller,drain} = require('./matrix.cjs');
  const origin = await launch(config.files.origin.file);
  const admin = controller(origin.service.baseUrl,config.control);
  try {
    for (const role of roles) {
      const server = await launch(config.files[role].file,origin.service.baseUrl);
      try {
        await matrix({admin,role,url:server.service.baseUrl,access:config.access,report,save,local:true});
      } finally { await server.close(); }
    }
  } finally {
    try { report.drained = await drain(admin); }
    finally { await origin.close();save(); }
  }
}
module.exports.rehearse = rehearse;
