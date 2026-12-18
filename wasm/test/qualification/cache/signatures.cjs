'use strict';
const assert = require('node:assert/strict');
const order = rows => rows.toSorted((a,b)=>(a.module+'.'+a.name).localeCompare(b.module+'.'+b.name));
// Independent final-binary oracle via pinned Node's Wasm type reflection.
// Exact module, field, multiplicity, parameter types and result for each import.
function signatures(id,wasm) {
  const actual = order(WebAssembly.Module.imports(new WebAssembly.Module(wasm))
    .map(({module,name,kind,type})=>({module,name,kind,...type})));
  const expected = [];
  function add(module,fields) {
    for (const [name,arity] of Object.entries(fields)) expected.push({module,name,kind:'function',
      parameters:Array.isArray(arity)?arity:Array(arity).fill('i32'),results:['i32']});
  }
  add('fastly_abi',{init:['i64']});
  add('fastly_http_req',{body_downstream_get:2,method_get:4,uri_get:4});
  add('fastly_http_body',{new:1,write:5});
  add('fastly_http_resp',{new:1,header_append:5,send_downstream:3,status_set:2});
  const grip = id==='fanout' || id==='websocket';
  const cache = ['transaction','simple','bounded','sync'].includes(id);
  if (id === 'sensor') {
    add('sensor',{begin:1,acquire:1,release:1});
    add('fastly_http_resp',{status_get:2});
    add('fastly_async_io',{select:4});
    add('wasi_snapshot_preview1',{clock_time_get:['i32','i64','i32']});
  }
  if (grip || cache || ['live','prepared'].includes(id)) {
    add('fastly_http_req',{close:1});
    add('fastly_http_body',{close:1});
    if (grip) add('fastly_http_req',{[id==='fanout'?'redirect_to_grip_proxy_v2':'redirect_to_websocket_proxy_v2']:3});
    else {
      add('fastly_http_req',{header_append:5,header_values_get:8,method_set:3,new:1,
        pending_req_poll_v2:5,pending_req_wait_v2:4,send_async:5,uri_set:3});
      add('fastly_http_body',{read:4});
      add('fastly_http_resp',{close:1,header_values_get:8,status_get:2});
      add('fastly_async_io',{select:4});
      add('wasi_snapshot_preview1',{clock_time_get:['i32','i64','i32'],fd_write:4});
    }
  }
  if (cache) {
    add('fastly_http_body',{abandon:1});
    add('fastly_cache',{close:1,get_body:4,get_length:2,get_state:2});
    if (id === 'simple') add('fastly_cache',{lookup:5,insert:5});
    else {
      add('fastly_cache',{transaction_cancel:1,transaction_insert:4});
      add('fastly_cache',id === 'bounded'
        ? {transaction_lookup_async:5,cache_busy_handle_wait:2,close_busy:1}
        : {transaction_lookup:5});
    }
  }
  assert.deepEqual(actual,order(expected),id+' binary imports');
  return actual;
}

module.exports = {signatures, order};
