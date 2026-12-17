'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {build,inspect}=require('./build.cjs');
const {audit}=require('./audit.cjs');
const {root}=require('../hosted/build.cjs');

async function run(mode,source,digest,destination) {
  process.umask(0o077);
  assert(['local','hosted','verify-local','verify-hosted','retire'].includes(mode));
  const local=mode.endsWith('local');
  const bundle=fs.realpathSync(source), dir=path.resolve(destination);
  const file=n=>path.join(dir,n+'.json');
  const read=n=>JSON.parse(fs.readFileSync(file(n)));
  const save=(n,value)=>{
    fs.writeFileSync(file(n)+'.tmp',JSON.stringify(value,null,2)+'\n');
    fs.renameSync(file(n)+'.tmp',file(n));
  };
  if (mode==='retire') return require('./hosted.cjs').retire(dir,read,save,digest);
  const replay=mode.startsWith('verify-');
  if (!replay) {
    const parent=fs.realpathSync(path.dirname(dir));
    assert(parent!==root && !parent.startsWith(root+path.sep));
    fs.mkdirSync(dir);
    const {identity,config}=build(bundle,digest,dir,!local);
    save('identity',identity);
    if (local) await require('./local.cjs')(config,save);
    else await require('./hosted.cjs').measure(dir,config,read,save);
  }
  assert.deepEqual(read('identity'),inspect(bundle,digest));
  const {rows,events,delay}=read('measurements');
  if (!local) require('./hosted.cjs').verify(read);
  const report=audit(rows,events,local,delay);
  if (replay) assert.deepEqual(report,read('report'));
  else save('report',report);
  console.log(report.lane,report.status,report.responses,'responses',report.failures.length,'failures');
  if (report.status!=='passed') process.exitCode=1;
}
run(...process.argv.slice(2)).catch(e=>{
  if (process.argv[2]?.endsWith('local')) console.error(e);
  else console.error('Qualification incomplete',e.name,e.code||'',e.status||'',e.stack?.split('\n').find(l=>l.includes('at '))?.trim());
  process.exitCode=1;
});
