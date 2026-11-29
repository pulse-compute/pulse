'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { prepare, verifyMember, counters, CGROUP2 } = require('./cgroup.cjs');
const limit = 512 * 1048576;
// This is a control-protocol simulation. It is never real kernel-cap evidence.
function fixture() {
  const files = new Map(), dirs = new Map([['/cg', 1], ['/cg/delegated', 2]]), writes = [];
  let serial = 2, type = CGROUP2, stuck = false, denied;
  const put = (dir, values) => { for (const [name,value] of Object.entries(values)) files.set(path.join(dir,name), String(value)); };
  put('/cg', {'memory.max':'max'});
  put('/cg/delegated', {'cgroup.subtree_control':'memory','cgroup.procs':'','memory.max':limit*4,'memory.high':'max','memory.swap.max':'max','memory.current':0});
  const io = {
    realpathSync: p => p,
    statfsSync: p => ({type:p.startsWith('/cg')?type:0}),
    readFileSync(p) { if (!files.has(p)) throw Object.assign(Error(p),{code:'ENOENT'}); return files.get(p); },
    readdirSync: p => [...dirs.keys()].filter(d=>d!==p&&path.dirname(d)===p).map(d=>({name:path.basename(d),isDirectory:()=>true})),
    mkdirSync(p) { assert.ok(!dirs.has(p));dirs.set(p,++serial);put(p,{'memory.max':'max','memory.high':'max','memory.swap.max':'max','memory.oom.group':0,'memory.current':0,'memory.peak':0,'memory.events.local':'max 0\noom 0\noom_kill 0','memory.stat':'anon 0\nfile 0','cgroup.procs':'','cgroup.kill':''}); },
    statSync(p) { assert.ok(dirs.has(p));return {dev:9,ino:dirs.get(p)}; },
    writeFileSync(p,value) { if(p.endsWith(denied||'!'))throw Object.assign(Error('denied'),{code:'EACCES'});assert.ok(files.has(p));writes.push([p,value]);files.set(p,value);if(p.endsWith('/cgroup.kill')&&!stuck)files.set(path.join(path.dirname(p),'cgroup.procs'),''); },
    existsSync: p=>files.has(p),
    rmdirSync(p) { assert.equal(files.get(path.join(p,'cgroup.procs')),'');dirs.delete(p);for(const key of files.keys())if(path.dirname(key)===p)files.delete(key); }
  };
  return {io,files,dirs,writes,setType:v=>type=v,setStuck:()=>stuck=true,deny:v=>denied=v};
}
(async()=>{
  const bad=fixture();bad.setType(0);assert.throws(()=>prepare('/cg/delegated',limit,bad.io),/cgroup v2/);assert.equal(bad.writes.length,0);
  for(const [file,value,message] of [['cgroup.subtree_control','cpu',/memory controller/],['cgroup.procs','123',/empty/],['memory.max',String(limit),/both server limits/]]){
    const f=fixture();f.files.set('/cg/delegated/'+file,value);assert.throws(()=>prepare('/cg/delegated',limit,f.io),message);assert.equal(f.writes.length,0);
  }
  const occupied=fixture();occupied.dirs.set('/cg/delegated/unrelated',3);assert.throws(()=>prepare('/cg/delegated',limit,occupied.io),/existing child/);
  assert.throws(()=>counters('oom 1\noom 2'));assert.throws(()=>counters('oom -1'));
  const f=fixture(),manager=prepare('/cg/delegated',limit,f.io),leaf=manager.create('sustained');
  assert.equal(manager.ancestors.length,2);assert.equal(leaf.snapshot().limitBytes,limit);
  assert.ok(f.writes.every(([file])=>path.dirname(file)===leaf.path));
  assert.throws(()=>verifyMember(leaf.snapshot(),123),/sole process/);
  f.files.set(leaf.path+'/cgroup.procs','123');verifyMember(leaf.snapshot(),123);
  f.files.set(leaf.path+'/memory.events.local','max 2\noom 1\noom_kill 1');assert.throws(()=>verifyMember(leaf.snapshot(),123),/Kernel OOM/);
  assert.equal(leaf.snapshot().events.oom_kill,1);
  f.files.set(leaf.path+'/memory.swap.max','1');assert.throws(()=>leaf.snapshot(),/Swap/);f.files.set(leaf.path+'/memory.swap.max','0');
  f.files.set(leaf.path+'/memory.max',String(limit+1));assert.throws(()=>leaf.snapshot(),/memory.max changed/);f.files.set(leaf.path+'/memory.max',String(limit));
  const clean=await leaf.cleanup(async()=>{});assert.equal(clean.killed,true);assert.ok(!f.dirs.has(leaf.path));assert.ok(f.dirs.has('/cg/delegated'));
  const replaced=fixture(),replacement=prepare('/cg/delegated',limit,replaced.io).create('alternating');replaced.dirs.set(replacement.path,999);
  await assert.rejects(replacement.cleanup(),/identity changed/);assert.ok(!replaced.writes.some(([p])=>p.endsWith('cgroup.kill')));
  const stuck=fixture(),stuckLeaf=prepare('/cg/delegated',limit,stuck.io).create('sustained');stuck.files.set(stuckLeaf.path+'/cgroup.procs','123');stuck.setStuck();let waits=0;
  await assert.rejects(stuckLeaf.cleanup(async()=>{waits++;}),/remained populated/);assert.equal(waits,100);assert.ok(stuck.dirs.has(stuckLeaf.path));
  const partial=fixture(),partialManager=prepare('/cg/delegated',limit,partial.io);partial.deny('memory.swap.max');assert.throws(()=>partialManager.create('sustained'),/denied/);assert.equal(partialManager.leases.length,1);await partialManager.leases[0].cleanup();
  // Real fork/exec/IPC ordering through a regular-file fixture, not a cgroup.
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'pulse launch space '));
  try {
    fs.writeFileSync(path.join(temp,'cgroup.procs'),'');
    const script=path.join(temp,'child.cjs');fs.writeFileSync(script,"process.send({pid:process.pid,recorded:require('node:fs').readFileSync(process.argv[2]+'/cgroup.procs','utf8').trim()});process.on('disconnect',()=>process.exit());");
    const proc=fork(script,[temp],{execPath:'/bin/sh',execArgv:[path.join(__dirname,'cgroup-launch.sh'),temp,process.execPath],env:{...process.env,NODE_OPTIONS:''},stdio:['ignore','ignore','pipe','ipc']});
    await new Promise((resolve,reject)=>{let received=false;const timer=setTimeout(()=>{proc.kill('SIGKILL');reject(Error('IPC launcher timeout'));},5000);proc.on('error',reject);proc.on('message',message=>{try{assert.equal(message.pid,proc.pid);assert.equal(Number(message.recorded),proc.pid);received=true;proc.disconnect();}catch(error){proc.kill('SIGKILL');reject(error);}});proc.on('close',code=>{clearTimeout(timer);try{assert.ok(received);assert.equal(code,0);resolve();}catch(error){reject(error);}});});
  } finally {fs.rmSync(temp,{recursive:true,force:true});}
  console.log('ok - cgroup protocol: reject unavailable/shared parents, enforce readbacks/membership, preserve OOM evidence, bound cleanup, verify pre-exec IPC ordering (kernel enforcement not exercised)');
})().catch(error=>{console.error(error);process.exitCode=1;});
