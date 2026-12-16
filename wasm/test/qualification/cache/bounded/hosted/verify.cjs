// Offline validation of a redacted report. A sound negative result is valid evidence.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {digest,roles} = require('./build.cjs');
const {audit} = require('./audit.cjs');
const {schedule} = require('./schedule.cjs');

// Independently rebuilt at rehearsal and at deployment. A changed generator,
// probe or compiler needs a fresh comparison against the retained candidates.
const probePins = {
  2000:{
    sha256:'f61955b2d8f7201d5a668beaf9e90891c797a3aa26695b41bbe738dbc3777f3c',
    sourceSha256:'f34ea25a0f808688588c6d23ee040d6ec0ec5d479176cb6020bf6669ae1ac854'
  },
  1000:{
    sha256:'22fcdb72d50c7e6d7e0a613ed1f2c012a1e7122f5db0ab2d2b1fbbe0f81877fd',
    sourceSha256:'4f5258861ddef0947768d5b8fa12aaf8af1461f9bfa6522bd5bd7076b4b1125a'
  }
};

function snapshots(pins,events) {
  assert.equal(pins.length,2);
  assert.deepEqual(pins[0],pins[1]);
  assert.match(pins[0].sha256,/^[a-f0-9]{64}$/);
  // A strong listing includes the active epoch and per-trial synchronization
  // flags. Only the receipt subset is exported, with each event ID hashed.
  const total = Object.values(events).flat().length;
  assert(Number.isSafeInteger(pins[0].count) && pins[0].count>total &&
    pins[0].count<=total+1+3*Object.keys(events).length);
}

function packages(before,after,identity,budget,primary) {
  assert.deepEqual(after,before);
  const kinds = Object.values(roles);
  assert.deepEqual(Object.keys(before).sort(),[...kinds,'driver','origin'].sort());
  assert.equal(new Set(Object.values(before).map(r=>r.service)).size,6);
  for (const [kind,entry] of Object.entries(before)) {
    assert.match(entry.service,/^[a-f0-9]{64}$/);
    assert.match(entry.filesHash,/^[a-f0-9]{128}$/);
    assert.match(entry.packageSha512,/^[a-f0-9]{128}$/);
    const app = kinds.includes(kind);
    assert.equal(entry.version,budget===1000 && app ? 2 : 1);
    assert.equal(entry.wasmSha256,app ? identity.artifacts[budget][kind].sha256 : identity.helpers[kind]);
    if (primary) {
      assert.equal(entry.service,primary[kind].service);
      if (!app) assert.deepEqual(entry,primary[kind]);
    }
  }
}

function ledger(groups,local) {
  const seen = new Set();
  for (const group of Object.values(groups)) {
    assert(Array.isArray(group) && group.length>0);
    for (const e of group) {
      assert.deepEqual(Object.keys(e).sort(),['at','client','event','op','site']);
      assert.match(e.op,/^(current|verify|pending|ack|denial|released|barrier|value|[abcd])$/);
      assert.match(e.client,/^(xx|\d\d)$/);
      assert.equal(e.client==='xx',/^(released|value|[abcd])$/.test(e.op));
      assert.match(e.site,/^[A-Z0-9]{3,8}$/);
      assert.equal(e.site==='LOCAL',local);
      assert(Number.isSafeInteger(e.at) && e.at>=1e12 && e.at<1e13);
      assert.match(e.event,/^[a-f0-9]{16}$/);
      assert(!seen.has(e.event));
      seen.add(e.event);
    }
  }
}
function teardown(t) {
  assert.deepEqual(t,{deleted:true,services:6,kvDeleted:true,empty:true,storeStatus:404});
}

function verify(directory,bundle,local,isolate=false) {
  const suite = isolate==='matrix' ? require('./matrix/audit.cjs') :
    isolate ? require('./isolation/audit.cjs') : {schedule,audit,probePins};
  const read = name=>JSON.parse(fs.readFileSync(path.join(directory,name+'.json')));
  const identity = read('identity');
  assert.equal(identity.digest,digest);
  const receipt = require('../verify.cjs')(bundle,digest);
  assert.deepEqual(identity.source,receipt.candidate);
  assert.equal(identity.candidate.workingTree,'');
  for (const k of ['sourceTree','sourceRevision']) assert.match(identity.candidate[k],/^[0-9a-f]{40}$/);
  for (const k of ['driver','origin']) assert.match(identity.helpers[k],/^[0-9a-f]{64}$/);
  const verdicts = {};
  let primary;
  for (const budget of [2000,1000]) {
    const builds = identity.artifacts[budget];
    for (const kind of ['live','sync','bounded'])
      assert.equal(builds[kind].sha256,receipt.artifacts.find(a=>a.id===kind+'-'+budget).sha256);
    assert.deepEqual(builds.probe,suite.probePins[budget]);
    const records = fs.readFileSync(path.join(directory,'attempts-'+budget+'.jsonl'),'utf8').trimEnd().split('\n').map(JSON.parse);
    assert.equal(records.length,suite.schedule(budget).length);
    const events = read('receipts-'+budget);
    ledger(events,local);
    const measured = !local && suite.checkSwitch && budget===1000
      ? suite.checkSwitch(read('switch-1000'),events) : events;
    const result = suite.audit(budget,records,measured,local);
    assert.deepEqual(read('report-'+budget),result);
    verdicts[budget] = result.verdict;
    if (!local) {
      if (suite.readiness) suite.readiness.check(read('readiness-'+budget));
      const pins=read('snapshots-'+budget);
      snapshots(pins,events);
      if (suite.activationIds) assert.equal(pins[0].count,
        Object.values(events).flat().length+suite.activationIds(budget,records).length);
      const before = read('before-'+budget);
      packages(before,read('after-'+budget),identity,budget,primary);
      primary ||= before;
    }
  }
  if (!local) teardown(read('teardown'));
  return verdicts;
}
if (require.main===module) {
  const [lane,dir,bundle] = process.argv.slice(2);
  assert(['local','hosted'].includes(lane) && dir && bundle);
  console.log(lane,verify(dir,bundle,lane==='local'));
}
module.exports = {verify,packages,snapshots,teardown,ledger,probePins};
