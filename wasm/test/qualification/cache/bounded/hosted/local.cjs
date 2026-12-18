'use strict';
const http = require('node:http');
const { once } = require('node:events');
const { launch } = require('../../hosted/local.cjs');
const { roles } = require('./build.cjs');

// Run the same backend logic against a disposable, process-local store.
// This does not emulate network placement, KV visibility or service chaining.
module.exports = async function local(config,budget,tests,save,experiment) {
  const {trial,origin} = experiment || await import('./protocol.mjs');
  const signals = new Set();
  const markers = {has:k=>signals.has(k),set:k=>signals.add(k)};
  const rows = new Map();
  const store = {
    async list({prefix}) { return {list:[...rows.keys()].filter(k=>k.startsWith(prefix))}; },
    async get(k) { return rows.has(k) ? new Response(rows.get(k)) : null; },
    async put(k,v) { rows.set(k,v); }
  };
  const backend = http.createServer(async (req,res) => {
    try {
      const response = await origin(new Request('https://origin.test'+req.url,{headers:req.headers}),
        store,'LOCAL',value=>value===config.access,()=>{},markers);
      res.writeHead(response.status,Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch { res.writeHead(500).end(); }
  });
  const services = {};
  try {
    backend.listen(0,'127.0.0.1');
    await once(backend,'listening');
    for (const [role,kind] of Object.entries(roles)) services[kind] = await launch(
      config.versions[budget][role].file,'http://127.0.0.1:'+backend.address().port);
    for (const t of tests) {
      const url = services[t.kind].service.baseUrl + (t.kind==='live'?'/live':'/page');
      const fetchApp = (token,hint)=>fetch(url,{headers:{...hint,'x-access':token},signal:AbortSignal.timeout(6000)});
      const signal=async op=>{
        const response=await fetch('http://127.0.0.1:'+backend.address().port+'/'+op,
          {headers:{'x-access':config.access+'.'+t.id+'.00'},signal:AbortSignal.timeout(6000)});
        await response.arrayBuffer();
        if (op==='prime' || op==='held') return response.status;
        if (response.status!==200) throw Error('Unconfirmed local signal');
      };
      save(t,await trial(t,store,fetchApp,config.access,'LOCAL',config.launch?signal:undefined));
    }
    return [...rows.keys()];
  } finally {
    backend.closeAllConnections();
    backend.close();
    await Promise.all(Object.values(services).map(s=>s.close()));
  }
};
