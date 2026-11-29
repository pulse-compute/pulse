'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {compare,allocations}=require('./analyze.cjs');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'pulse-memory-graph-'));
const secret='private-payload-must-not-appear';
function fixture(extra){
  // Root -> Map -> Object; Root -weak-> Object -> code. A string is strongly
  // reachable but its payload/property names must never appear in analysis.
  const strings=['root','Map','Object','system / BytecodeArray',secret];
  const nodes=[0,0,1,0,2, 1,1,3,32,extra?2:0, 1,2,5,24,1, 2,3,7,64,0];
  const edges=[0,0,5, 1,0,10];
  if(extra){edges.push(0,4,20,0,4,25);nodes.push(1,2,9,48,0,3,4,11,16,0);}
  edges.push(0,0,15);
  return {snapshot:{meta:{node_fields:['type','name','id','self_size','edge_count'],node_types:[['synthetic','object','code','string']],edge_fields:['type','name_or_index','to_node'],edge_types:[['property','weak']]}},nodes,edges,strings};
}
try{
  const before=path.join(directory,'before.json'),after=path.join(directory,'after.json');
  fs.writeFileSync(before,JSON.stringify(fixture(false)));fs.writeFileSync(after,JSON.stringify(fixture(true)));
  const result=compare(before,after);
  assert.equal(result.addedNodes,2);assert.equal(result.addedBytes,64);assert.equal(result.removedNodes,0);
  assert.equal(result.netShallowBytes,64);assert.equal(result.unreachableNewBytes,0);
  assert.ok(result.newNodeRootPaths.some(r=>r.path.includes('object: Map')));
  assert.ok(!JSON.stringify(result).includes(secret));
  const profile=path.join(directory,'profile.json');
  fs.writeFileSync(profile,JSON.stringify({head:{callFrame:{url:'',lineNumber:-1,functionName:secret},selfSize:0,children:[{callFrame:{url:'https://'+secret,lineNumber:1,functionName:secret},selfSize:16384,children:[]}]}}));
  const sample=allocations(profile,directory);assert.equal(sample.estimatedBytes,16384);assert.ok(!JSON.stringify(sample).includes(secret));
  // Newly introduced nodes reachable only through weak edges have no strong root path.
  fs.writeFileSync(before,JSON.stringify({...fixture(false),nodes:[0,0,1,0,0],edges:[]}));
  const weak=compare(before,after);assert.equal(weak.unreachableNewBytes,88);
  console.log('ok - heap identities, shallow deltas, weak-edge exclusion, root paths and payload-free aggregation');
}finally{fs.rmSync(directory,{recursive:true,force:true});}
require('../memory-soak/assert-contract.cjs');

require('../idle-latency/assert-contract.cjs');

require('../scheduling-visibility/assert-contract.cjs');
