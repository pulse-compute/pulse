'use strict';
// Run outside the measured server. These are shallow node sizes, not dominators.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
function census(file) {
  const bytes=fs.readFileSync(file), heap=JSON.parse(bytes);
  const fields=heap.snapshot.meta.node_fields, width=fields.length;
  const ti=fields.indexOf('type'),ni=fields.indexOf('name'),si=fields.indexOf('self_size');
  const types=heap.snapshot.meta.node_types[ti], byType={}, byName={};
  for(let i=0;i<heap.nodes.length;i+=width){
    const type=types[heap.nodes[i+ti]],name=heap.strings[heap.nodes[i+ni]],size=heap.nodes[i+si];
    for(const [map,key] of [[byType,type],[byName,type+': '+name]]){
      const row=map[key]??={count:0,bytes:0};row.count++;row.bytes+=size;
    }
  }
  return {sha256:crypto.createHash('sha256').update(bytes).digest('hex'),byType,byName};
}
function diff(before,after) {
  return [...new Set([...Object.keys(before),...Object.keys(after)])].map(name=>({name,
    count:(after[name]?.count||0)-(before[name]?.count||0),
    bytes:(after[name]?.bytes||0)-(before[name]?.bytes||0)})).sort((a,b)=>b.bytes-a.bytes);
}
const directory=path.resolve(process.argv[2]);
const result={method:'V8 heap snapshot node-count and shallow-byte differences; excludes external/native memory; no dominator or root-cause claim',lanes:{}};
const lanes = process.argv.length > 3 ? process.argv.slice(3) : ['native-unobserved','native-observed','native-idle'];
for(const lane of lanes){
  if (!/^[a-z0-9-]+$/.test(lane)) throw new TypeError('Invalid heap census lane name.');
  const before=census(path.join(directory,lane+'-before.heapsnapshot')),after=census(path.join(directory,lane+'-after.heapsnapshot'));
  const rows=diff(before.byName,after.byName);
  result.lanes[lane]={beforeSha256:before.sha256,afterSha256:after.sha256,byType:diff(before.byType,after.byType),
    // Strings can contain payloads. Keep only engine/object constructor categories.
    largestGrowth:rows.filter(r=>r.bytes>0&&!/^(string|concatenated string|sliced string):/.test(r.name)).slice(0,25),
    largestReduction:rows.filter(r=>r.bytes<0&&!/^(string|concatenated string|sliced string):/.test(r.name)).slice(-10)};
}
fs.writeFileSync(path.join(directory,'heap-census.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
