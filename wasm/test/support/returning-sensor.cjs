'use strict';

// A disposable external package with independently reachable immediate and
// pending measurements. Only the package knows the pending handle or tags.
// The driver chooses the no-dispatch branch. The package maps it to a tag.
const fixture = require('./cache-text-fixture.cjs');
const abi = (module, name, ...parameters) => ({ module, name, parameters, results: ['i32'] });
const input = { name: 'channel', type: 'number' };
const ready = { status: 'ready', fields: [{ name: 'ok', type: 'boolean' }] };
const wait = { version: 'bounded-wait.v1', capMs: 150, reserveMs: 250 };
const definitions = {
  sample: { id: 'sensor.v1', operation: 'sample', inputs: [input], variants: [ready],
    imports: [abi('sensor', 'measure', 'i32')] },
  observe: { id: 'sensor.v1', operation: 'observe', inputs: [input], wait,
    variants: [ready, ...['skipped', 'timeout', 'error'].map(status => ({ status, fields: [] }))],
    imports: ['begin', 'acquire', 'release'].map(name => abi('sensor', name, 'i32')) }
};
const runtime = {
  sample: `
function __fixture_sample_run(channel: f64): PulseResult {
  return new PulseResult("ready").flag("ok", __fixture_sample(i32(channel)) > 0)
}
function __fixture_sample_dispose(): void {}`,
  observe: `
function __fixture_observe_skip(): PulseResult { return new PulseResult("skipped") }
function __fixture_observe_run(channel: f64): PulseResult {
  const pending = __fixture_observe(i32(channel))
  if (pending < 0) return new PulseResult("error")
  const outcome = pulseReturningWait(pending)
  if (outcome == "ready") {
    const value = __fixture_observe_acquire(pending)
    if (value < 0) return new PulseResult("error")
    return new PulseResult("ready").flag("ok", value > 0)
  }
  if (pulseReturningCleanup(__fixture_observe_release(pending)) != 0) return new PulseResult("error")
  return new PulseResult(outcome == "closed" ? "error" : outcome)
}
function __fixture_observe_dispose(): void {}`
};
function sensor() {
  return fixture({ name: '@outside/instrument', definitions, runtime, types: `
    type Ready = { status: "ready", ok: boolean };
    export function sample(ctx: object, channel: number): Promise<Ready>;
    export function observe(ctx: object, channel: number): Promise<Ready | { status: "skipped" | "timeout" | "error" }>;` });
}

// Independent ABI oracle. Build an import-only Wasm module, never a driver.
const imports = [abi('fastly_async_io', 'select', 'i32', 'i32', 'i32', 'i32'),
  abi('wasi_snapshot_preview1', 'clock_time_get', 'i32', 'i64', 'i32'),
  abi('sensor', 'begin', 'i32'), abi('sensor', 'acquire', 'i32'), abi('sensor', 'release', 'i32')];
const baseline = imports.slice(0, 2).map(({ module, name }) => ({ module, name, kind: 'function' }));
function wasm(rows = imports) {
  const code = { i32: 127, i64: 126, f32: 125, f64: 124 };
  const vector = bytes => [...(bytes.length < 128 ? [bytes.length] : [128 | bytes.length & 127, bytes.length >> 7]), ...bytes];
  const name = s => vector(Buffer.from(s));
  const types = rows.flatMap(row => [96, ...vector(row.parameters.map(t => code[t])), ...vector(row.results.map(t => code[t]))]);
  const functions = rows.flatMap((row, i) => [...name(row.module), ...name(row.name), 0, i]);
  return Buffer.from([0,97,115,109,1,0,0,0, 1,...vector([rows.length, ...types]), 2,...vector([rows.length, ...functions])]);
}
module.exports = { sensor, wait, definitions, runtime, imports, baseline, wasm };
