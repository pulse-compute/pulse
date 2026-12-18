'use strict';
// Build a disposable, separately named benchmark package before packing.
// Reuse only the bounded codec and body helpers. No transaction or claim API.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

module.exports = function simple(source, dest) {
  const name = '@outside/simple-fixture';
  const read = file => fs.readFileSync(path.join(source,file),'utf8');
  const write = (file, value) => fs.writeFileSync(path.join(dest,file),value);
  const json = (file, value) => write(file,JSON.stringify(value,null,2)+'\n');
  fs.mkdirSync(path.join(dest,'runtime'),{recursive:true});
  for (const file of ['pulsewasm.manifest.cjs','builder.cjs','support.as.ts']) write(file,read(file));
  write('README.md','Private simple-insert measurement control. No ownership or collapse guarantee.\n');
  json('package.json',{...JSON.parse(read('package.json')),name});
  const product = JSON.parse(read('pulse.package.json'));
  product.npmPackage = product.authoring.import = product.targets.native.lowerableSubpath = name;
  product.contractId = 'outside.simple-fixture';
  product.authoring.symbols = ['lookup','fill'];
  product.authoring.namespace = product.ownership.profileFragment = 'simple';
  json('pulse.package.json',product);
  write('index.js','function unsupported(){throw Error("native only")} export {unsupported as lookup,unsupported as fill}');
  write('index.d.ts',`
    type Failure = { status: 'error', code: string, outcome: string } | {status:'bypass', reason:string};
    export function lookup(ctx:object,key:string):Promise<{status:'hit',text:string}|{status:'miss'}|Failure>;
    export function fill(ctx:object,key:string,text:string,ttlSeconds:number):Promise<{status:'filled'}|Failure>;
  `);
  const {lookup,fill} = structuredClone(require(path.join(source,'definitions.cjs')));
  lookup.id = fill.id = 'simple-text.v1';
  lookup.variants.find(v=>v.status==='miss').fields = [];
  lookup.imports = lookup.imports.filter(i=>i.name!=='transaction_cancel');
  lookup.imports[0].name = 'lookup';
  fill.inputs = fill.inputs.filter(i=>i.name!=='claim');
  fill.imports[0].name = 'insert';
  fill.imports[0].parameters.push('i32');
  write('definitions.cjs','module.exports = '+JSON.stringify({lookup,fill}));
  function helpers(file, start, end) {
    const code = read('runtime/'+file+'.as.ts');
    const a = code.indexOf('function '+start+'('), b = code.indexOf('function '+end+'(');
    assert(a>=0 && b>a,'Shared fixture helpers changed');
    return code.slice(a,b);
  }
  write('runtime/lookup.as.ts',helpers('lookup','failure','detach')+
    helpers('lookup','decodeHit','__fixture_lookup_run')+`
function __fixture_lookup_dispose(): void {}
function __fixture_lookup_run(key: string): PulseResult {
  if (!validKey(key)) return failure("key")
  const bytes = String.UTF8.encode("pulse:ct1:" + key)
  const scratch = new ArrayBuffer(40), ptr = changetype<usize>(scratch)
  if (__fixture_lookup(changetype<usize>(bytes), bytes.byteLength, 0, ptr, ptr+16) != 0) return failure("lookup")
  const h = load<i32>(ptr+16)
  let result: PulseResult
  if (!pulseReturningActive()) result = failure("budget")
  else if (__fixture_lookup_get_state(h, ptr+20) != 0) result = failure("state")
  else if ((load<i32>(ptr+20) & 7) == 3) result = openHit(h, ptr)
  else result = new PulseResult("miss")
  return finishRead(result, __fixture_lookup_close(h))
}
`);
  write('runtime/fill.as.ts',helpers('fill','completeWrite','__fixture_fill_run')+`
function __fixture_fill_dispose(): void {}
function __fixture_fill_run(key: string, text: string, ttl: f64): PulseResult {
  if (!validKey(key)) return failure("key")
  if (ttl != 2) return failure("ttl")
  const wire = String.UTF8.encode("pulse:ct1:" + key)
  const bytes = String.UTF8.encode(text)
  if (bytes.byteLength > 4096) return bypass("too-large")
  const config = new ArrayBuffer(128), ptr = changetype<usize>(config)
  store<u64>(ptr, 2000000000)
  store<u64>(ptr+48, bytes.byteLength)
  if (!pulseReturningActive()) return failure("budget")
  if (__fixture_fill(changetype<usize>(wire), wire.byteLength, 64, ptr, ptr+120) != 0)
    return failure("insert", "unknown")
  const writer = load<i32>(ptr+120)
  const written = completeWrite(writer, bytes, ptr+124)
  const status = pulseReturningCleanup(written ? pulseBodyClose(writer) : pulseBodyAbandon(writer))
  if (!written || status != 0) return failure("write", "unknown")
  return new PulseResult("filled")
}
`);
};
