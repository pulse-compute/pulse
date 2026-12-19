'use strict';
const assert = require('node:assert/strict');
const {isDeepStrictEqual}=require('node:util');
async function quietPoint(read, wait, expected) {
  const unsettled=[];
  for(let attempt=0;attempt<=10;attempt++){
    const point=await read();
    if(isDeepStrictEqual(point.resources,expected))return {...point,resourceSettlement:{retries:attempt,unsettled}};
    unsettled.push({atMs:point.atMs,resources:point.resources});
    if(attempt===10){try{assert.deepEqual(point.resources,expected,'persistent quiet resource drift');}
      catch(error){error.resourceSettlement={retries:attempt,unsettled};throw error;}}
    await wait(50);
  }
}
function options(args) {
  const quick = args.includes('--quick');
  const raw = args.find(arg => arg.startsWith('--rss-mib='))?.slice('--rss-mib='.length);
  assert.ok(raw && /^\d+$/.test(raw), 'Pass an explicit --rss-mib budget');
  const rssMiB = Number(raw); assert.ok(Number.isInteger(rssMiB) && rssMiB >= 64 && rssMiB <= 4096);
  return Object.freeze({ quick, rssMiB, rssBytes: rssMiB * 1048576, rounds: quick ? 6 : 180,
    roundMs: quick ? 1000 : 10000, phaseRounds: quick ? 1 : 30,
    requestsPerRound: quick ? 16 : 512, warmup: quick ? 16 : 256, concurrency: 8,
    settleMs: quick ? 1000 : 60000 });
}
function active(name, round, config) { return name === 'sustained' || Math.floor(round / config.phaseRounds) % 2 === 0; }
function assertCapacity(sample, config) {
  assert.ok(Number.isFinite(sample.rss) && sample.rss > 0);
  assert.ok(Number.isFinite(sample.kernelPeakRss) && sample.kernelPeakRss > 0);
  assert.ok(sample.rss <= config.rssBytes && sample.kernelPeakRss <= config.rssBytes, 'RSS budget exceeded');
}
function assertComplete(lane, name, config) {
  assert.equal(lane.points.length, config.rounds + 1, 'All scheduled rounds must complete');
  assert.equal(lane.rounds.length, config.rounds);
  for(let i=0;i<config.rounds;i++){
    assert.equal(lane.rounds[i].active,active(name,i,config));
    assert.equal(lane.rounds[i].latency?.count || 0,active(name,i,config)?config.requestsPerRound:0);
  }
  for(const point of lane.points)assertCapacity(point.budget,config);
  const activeRounds=Array.from({length:config.rounds},(_,i)=>active(name,i,config)).filter(Boolean).length;
  assert.equal(lane.requests, activeRounds * config.requestsPerRound);
  assert.equal(lane.final.status.observation.requestsStarted, lane.requests + config.warmup);
  assert.equal(lane.final.status.observation.requestsCompleted, lane.requests + config.warmup);
  assert.equal(lane.final.status.observation.requestsFailed, 0);
  assert.equal(lane.final.status.observation.admissionRejected, 0);
  assert.equal(lane.close.forced, false);
  for(const count of [lane.final.status.activeRequests,lane.final.status.observation.ownedRequests,lane.final.status.observation.effects.pending,lane.final.status.observation.cleanup.pending])assert.equal(count,0);
  assertCapacity(lane.final.budget,config);
  assert.ok(lane.points.at(-1).atMs-lane.points[0].atMs >= config.rounds * config.roundMs);
}
module.exports={options,active,assertCapacity,assertComplete,quietPoint};
