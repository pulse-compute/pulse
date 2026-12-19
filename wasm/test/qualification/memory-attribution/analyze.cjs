'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const safeNames = new Set(['(GC roots)','(Global handles)','(Stack roots)','(Strong roots)','(Compilation cache)',
  '(Builtins)','(Handle scope)','(Read-only roots)','(Internalized strings)','(Global object)',
  '(bytecode)','(constant pool)','(object elements)','(object properties)','(code deopt data)',
  'Object','Array','Map','Set','WeakMap','WeakSet','Promise','Context','Function','Buffer','ArrayBuffer',
  'Uint8Array','WebAssembly.Module','WebAssembly.Instance','WebAssembly.Memory','IncomingMessage','ServerResponse',
  'AbortController','AbortSignal','Socket','TCP','Server','Timeout','RegExp','system / Context']);
function graph(file) {
  const bytes = fs.readFileSync(file), heap = JSON.parse(bytes), meta = heap.snapshot.meta;
  const nf = meta.node_fields, ef = meta.edge_fields, nw = nf.length, ew = ef.length;
  const ti = nf.indexOf('type'), ni = nf.indexOf('name'), ii = nf.indexOf('id'), si = nf.indexOf('self_size'), ci = nf.indexOf('edge_count');
  const eti = ef.indexOf('type'), to = ef.indexOf('to_node'), types = meta.node_types[ti], edgeTypes = meta.edge_types[eti];
  const n = heap.nodes.length / nw, offsets = new Uint32Array(n + 1), ids = new Set();
  const type = i => types[heap.nodes[i*nw+ti]], size = i => heap.nodes[i*nw+si], id = i => heap.nodes[i*nw+ii];
  const label = i => {
    const t = type(i), name = heap.strings[heap.nodes[i*nw+ni]];
    return t + (safeNames.has(name) || ((t === 'hidden' || t === 'code') && /^system \/ [A-Za-z0-9_]+$/.test(name)) ? ': ' + name : '');
  };
  for(let i=0;i<n;i++){ offsets[i+1]=offsets[i]+heap.nodes[i*nw+ci]*ew; ids.add(id(i)); }
  assert.equal(offsets[n], heap.edges.length);
  return { sha256:digest(bytes), n, ids, id, type, label, size,
    isMapText(i) { return type(i)==='string' && /^[0-9a-f]+-[0-9a-f]+ [rwxps-]{4} /.test(heap.strings[heap.nodes[i*nw+ni]]); },
    eachEdge(i, visit) { for(let p=offsets[i];p<offsets[i+1];p+=ew) visit(heap.edges[p+to]/nw,edgeTypes[heap.edges[p+eti]]); } };
}
function paths(g) {
  // One shortest root path in the snapshot's non-weak graph, not dominators.
  const parents = new Int32Array(g.n).fill(-1), queue = new Uint32Array(g.n);
  let read=0,write=1;queue[0]=0;parents[0]=0;
  while(read<write){const from=queue[read++];g.eachEdge(from,(to,type)=>{
    if(type!=='weak'&&parents[to]===-1){parents[to]=from;queue[write++]=to;}
  });}
  return { parents, reachable:write, label(i) {
    if(parents[i]===-1)return ['no-nonweak-root-path'];
    const route=[];let cursor=i;
    for(let depth=0;depth<128;depth++){route.push(g.label(cursor));if(cursor===0)break;cursor=parents[cursor];}
    route.reverse();return route.length>10?[...route.slice(0,4),'…',...route.slice(-5)]:route;
  } };
}
function compare(beforeFile,afterFile) {
  const before=graph(beforeFile),after=graph(afterFile),routes=paths(after),byKind={},newPaths={};
  let addedBytes=0,addedNodes=0,removedBytes=0,removedNodes=0,unreachableNewBytes=0;
  const addedMapText=[];
  for(let i=0;i<before.n;i++){
    const k=before.label(i);byKind[k]??={count:0,bytes:0};byKind[k].count--;byKind[k].bytes-=before.size(i);
    if(!after.ids.has(before.id(i))){removedBytes+=before.size(i);removedNodes++;}
  }
  for(let i=0;i<after.n;i++){
    const k=after.label(i);byKind[k]??={count:0,bytes:0};byKind[k].count++;byKind[k].bytes+=after.size(i);
    if(before.ids.has(after.id(i)))continue;
    addedBytes+=after.size(i);addedNodes++;
    if(after.isMapText(i))addedMapText.push({shallowBytes:after.size(i),path:routes.label(i)});
    if(routes.parents[i]===-1)unreachableNewBytes+=after.size(i);
    const key=JSON.stringify(routes.label(i));const row=newPaths[key]??={nodes:0,shallowBytes:0};row.nodes++;row.shallowBytes+=after.size(i);
  }
  const groups=Object.entries(byKind).map(([kind,value])=>({kind,...value})).sort((a,b)=>b.bytes-a.bytes);
  const byType={};for(const row of groups){const type=row.kind.split(':')[0];byType[type]??={count:0,bytes:0};byType[type].count+=row.count;byType[type].bytes+=row.bytes;}
  return { beforeSha256:before.sha256,afterSha256:after.sha256,addedNodes,addedBytes,removedNodes,removedBytes,
    netShallowBytes:groups.reduce((s,r)=>s+r.bytes,0),unreachableNewBytes,byType,byKind:groups,addedMapText,
    largestGrowth:groups.filter(r=>r.bytes>0).slice(0,25),largestReduction:groups.filter(r=>r.bytes<0).slice(-15),
    newNodeRootPaths:Object.entries(newPaths).map(([route,row])=>({path:JSON.parse(route),...row})).sort((a,b)=>b.shallowBytes-a.shallowBytes).slice(0,20) };
}
function allocations(file,root) {
  const bytes=fs.readFileSync(file),profile=JSON.parse(bytes),groups={};
  const safeSource=url=>{
    const s=url.replace(/^file:\/\//,'');
    if(/^node:[a-zA-Z0-9_/-]+$/.test(s))return s;
    if(s.startsWith(root+'/'))return s.slice(root.length+1);
    if(s.includes('/consumer/'))return '<fixture>/'+s.split('/consumer/')[1];
    return s?'(external-or-engine)':'(dynamic-or-native)';
  };
  function walk(node,ancestors){
    const frame=node.callFrame,location=safeSource(frame.url)+':'+(frame.lineNumber+1),stack=[...ancestors,location].slice(-6);
    if(node.selfSize){const key=JSON.stringify(stack);groups[key]=(groups[key]||0)+node.selfSize;}
    for(const child of node.children||[])walk(child,stack);
  }
  walk(profile.head,[]);
  return {sha256:digest(bytes),method:'16384-byte statistical sampling of allocations still live at stop; estimated self sizes, not total churn or native allocations',
    estimatedBytes:Object.values(groups).reduce((s,n)=>s+n,0),stacks:Object.entries(groups).map(([s,bytes])=>({stack:JSON.parse(s),bytes})).sort((a,b)=>b.bytes-a.bytes).slice(0,30)};
}
function main(directory) {
  const report=JSON.parse(fs.readFileSync(path.join(directory,'report.json')));
  assert.equal(report.status,'passed');
  const result={version:'pulse.memory-attribution-analysis.v1',method:'Heap node identity deltas and representative shortest non-weak snapshot-root paths; not dominators, not retained sizes, not a GC ephemeron model. Labels omit string values, property names and function names. Native allocator measurements are separate.',lanes:{}};
  for(const lane of ['heap','idle']){
    if(!report.lanes[lane]?.heaps)continue;
    result.lanes[lane]={};
    for(const phase of ['after','idle','closed'])result.lanes[lane][phase]=compare(path.join(directory,lane+'-before.heapsnapshot'),path.join(directory,lane+'-'+phase+'.heapsnapshot'));
  }
  if(report.lanes.sampled)result.allocations=allocations(path.join(directory,'sampled-allocations.json'),path.resolve(__dirname,'../../../..'));
  fs.writeFileSync(path.join(directory,'analysis.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify({status:'passed',analysis:path.join(directory,'analysis.json')}));
}
if(require.main===module)main(path.resolve(process.argv[2]));
module.exports={graph,paths,compare,allocations};
