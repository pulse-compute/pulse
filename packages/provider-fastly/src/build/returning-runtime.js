'use strict';

const contract = require('@pulse-compute/wasm-contracts/provider/toolchain').hostExtensions;
const { normalizeReturningPin } = require('../toolchain/returning-pin');

function authorize(policy, bindings = {}) {
  const rows = policy.contributions;
  if (rows[0]?.service !== contract.RETURNING_SERVICE) return;
  if (rows.some(row => !row.definition.runtimeSha256))
    contract.fail('TARGET', 'A selected returning operation has no execution binding.');
  if (normalizeReturningPin(bindings.returningSha256) !== contract.returning.grant(rows))
    contract.fail('BINDING', 'Returning execution requires the reviewed contribution set in fastly.bindings.returningSha256.');
}

const quote = JSON.stringify;
const types = {
  string: ['PULSE_VALUE_STRING', 'value.text'],
  number: ['PULSE_VALUE_NUMBER', 'value.number'],
  boolean: ['PULSE_VALUE_BOOLEAN', 'value.boolean != 0']
};
function valid(field, variable) {
  const check = [variable + '.kind == ' + types[field.type][0]];
  if (field.type === 'number') check.push('isFinite(' + variable + '.number)');
  if (field.values) check.push('(' + field.values.map(v => variable + '.text == ' + quote(v)).join(' || ') + ')');
  return check.join(' && ');
}

// Convert a closed, scalar result into a normal object handle. Reject extra,
// missing or mistyped fields before the value reaches the ready slot.
function bridge({ data: { entry, definition } }) {
  const inputs = definition.inputs.map((input,i) => `
  const a${i} = __pulse_fastly_value(__pulse_fastly_payload_field(args, ${quote(input.name)}))
  if (!(${valid(input,'a'+i)})) return 0`).join('');
  const args = definition.inputs.map(({type}, i) => types[type][1].replace('value', 'a'+i));
  const call = `${entry}_run(${args.join(', ')})`;
  const wait = definition.wait;
  // The active check samples the original request clock after argument
  // validation. Nothing in the package runs before the cutoff is frozen.
  const dispatch = wait ? `const canStart = __pulse_returning_prepare_wait(${wait.capMs}, ${wait.reserveMs})
  const result = (canStart ? ${call} : ${entry}_skip()).handle
  __pulse_returning_cutoff = -1` : `const result = ${call}.handle`;
  const variants = definition.variants.map(({status, fields}) => `
  if (tag.text == ${quote(status)} && object.keys.length == ${fields.length+1}) {
    ${fields.map((field,i) => `const f${i} = __pulse_fastly_value(__pulse_fastly_payload_field(object, ${quote(field.name)}))
    if (!(${valid(field,'f'+i)})) return 0`).join('\n    ')}
    return result
  }`).join('');
  return `
function ${entry}_dispatch(args: __PulseFastlyValue): i32 {${inputs}
  if (__pulse_fastly_last_error != 0 || !pulseReturningActive()) return 0
  ${dispatch}
  if (result <= 0 || __pulse_fastly_last_error != 0) return 0
  const object = __pulse_fastly_value(result)
  if (object.kind != PULSE_VALUE_OBJECT) return 0
  const tag = __pulse_fastly_value(__pulse_fastly_payload_field(object, "status"))
  if (tag.kind != PULSE_VALUE_STRING) return 0${variants}
  return 0
}`;
}
const unique = selected => [...new Set(selected.map(site => site.artifact))];

function source(selected, bindings, policy) {
  authorize(policy, bindings);
  const artifacts = unique(selected).sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const bounded = artifacts.some(a => a.data.definition.wait);
  const waitSource = bounded ? require('node:fs').readFileSync(require('node:path').join(__dirname, 'returning-wait.as.ts'), 'utf8') : '';
  return `
class PulseResult {
  readonly handle: i32 = host_value_object()
  readonly status: string
  constructor(status: string) {
    this.status = status
    this.text("status", status)
  }
  text(name: string, value: string): PulseResult {
    host_value_object_set(this.handle, __pulse_fastly_string_value(name), __pulse_fastly_string_value(value))
    return this
  }
  numeric(name: string, value: f64): PulseResult {
    host_value_object_set(this.handle, __pulse_fastly_string_value(name), host_value_number(value))
    return this
  }
  flag(name: string, value: bool): PulseResult {
    host_value_object_set(this.handle, __pulse_fastly_string_value(name), host_value_boolean(i32(value)))
    return this
  }
}
@external("fastly_http_body", "abandon") declare function pulseBodyAbandon(body: i32): i32
@external("fastly_http_body", "close") declare function pulseBodyClose(body: i32): i32
let __pulse_returning_site: i32 = -1
let __pulse_returning_ticket: i32 = 0
let __pulse_returning_result: i32 = 0
let __pulse_returning_delivering: bool = false
let __pulse_returning_disposed: bool = false
// A cleanup failure can occur after delivery or while preserving an earlier
// error. Retain one diagnostic bit without changing settlement or HTTP state.
let __pulse_returning_cleanup_failed: bool = false
function pulseReturningCleanup(status: i32): i32 {
  if (status != 0) __pulse_returning_cleanup_failed = true
  return status
}
export function pulse_fastly_returning_cleanup_failed(): i32 {
  return i32(__pulse_returning_cleanup_failed)
}
function pulseReturningActive(): bool {
  return __pulse_returning_site >= 0 && !__pulse_returning_disposed && !__pulse_invocation_closed && __pulse_fastly_last_error == 0 &&
    __pulse_fetch_request_check(__pulse_returning_site)
}
// One optional right per invocation. The driver permits a single start per
// instance. Keep this slot across ticket settlement and revoke it before dispose.
// The package retains its own resource and chooses its canonical key.
let __pulse_returning_issued: bool = false
let __pulse_returning_key: string = ""
let __pulse_returning_reference: string = ""
function pulseReturningHold(key: string): string {
  if (__pulse_returning_issued || !pulseReturningActive()) return ""
  __pulse_returning_issued = true
  __pulse_returning_key = key
  // Allocate a fresh two-unit string outside the single-character intern
  // table. Only this reference is authority. Serializing it yields inert "<>".
  __pulse_returning_reference = String.fromCharCode(60, 62)
  return __pulse_returning_reference
}
function __pulse_returning_revoke(): void {
  __pulse_returning_reference = ""
  __pulse_returning_key = ""
}
function pulseReturningTake(key: string, reference: string): bool {
  if (!pulseReturningActive() || !__pulse_returning_reference.length || key != __pulse_returning_key ||
      changetype<usize>(reference) != changetype<usize>(__pulse_returning_reference)) return false
  __pulse_returning_revoke()
  return true
}
function __pulse_returning_owns(i: i32): bool {
  return ${selected.map(s => 'i == ' + s.index).join(' || ')}
}
${waitSource}${artifacts.map(a => a.data.source + '\n' + a.data.runtime + '\n' + bridge(a)).join('\n')}
function __pulse_extension_begin(effectIndex: i32, payload: __PulseFastlyValue): void {
  const ticket = unchecked(__pulse_invocation_tickets[effectIndex])
  if (!__pulse_invocation_started || __pulse_invocation_closed || __pulse_returning_site >= 0 || ticket <= 0) {
    __pulse_fastly_fail(PULSE_ERROR_STATE, 290, effectIndex); return
  }
  __pulse_returning_site = effectIndex
  __pulse_returning_ticket = ticket
  const args = __pulse_fastly_value(__pulse_fastly_payload_field(payload, "invocation"))
  if (args.kind != PULSE_VALUE_OBJECT) { __pulse_fastly_fail(PULSE_ERROR_VALUE, 291, effectIndex); return }
  let result: i32 = 0
  ${selected.map(({index,artifact}) => `if (effectIndex == ${index}) result = ${artifact.data.entry}_dispatch(args)`).join('\n  ')}
  if (!pulseReturningActive()) return
  if (result <= 0) { __pulse_fastly_fail(PULSE_ERROR_VALUE, 292, effectIndex); return }
  __pulse_returning_result = result
  __pulse_fastly_ready_effect(effectIndex, result)
}
function __pulse_returning_clear(): void {${bounded ? '\n  __pulse_returning_cutoff = -1' : ''}
  __pulse_returning_site = -1
  __pulse_returning_ticket = 0
  __pulse_returning_result = 0
  __pulse_returning_delivering = false
}
function __pulse_returning_close(): void {
  if (__pulse_returning_disposed) return
  __pulse_returning_disposed = true
  __pulse_returning_revoke()
  __pulse_returning_clear()
  ${artifacts.map(a => a.data.entry + '_dispose()').join('\n  ')}
}
`;
}

// Only the driver's authenticated delivery may reach the exported result setter.
function hooks(selected) {
  if (selected.some(s => !s.artifact.data.runtime)) return [];
  const owner = 'host-extension.returning';
  const checkDelivery = selected.some(s => s.artifact.data.definition.wait)
    ? '!__pulse_returning_delivering || !pulseReturningActive()' : '!__pulse_returning_delivering';
  const guard = extra => `  if (!__pulse_returning_owns(effect)) return true
  if (effect != __pulse_returning_site || result <= 0 || result != __pulse_returning_result ||
      __pulse_invocation_closed || ${extra}) {
    __pulse_fastly_fail(PULSE_ERROR_STATE, 293, effect); return false
  }
  return true`;
  return [
    { point:'effect.settle', owner, order:0, body:guard('ticket != __pulse_returning_ticket') },
    { point:'effect.deliver', owner, order:0,
      before:'  __pulse_returning_delivering = __pulse_returning_owns(effect)',
      after:'  if (__pulse_returning_delivering) __pulse_returning_clear()' },
    { point:'effect.result', owner, order:0, body:guard(checkDelivery) },
    { point:'invocation.close', owner, order:0, body:'  __pulse_returning_close()' }
  ];
}

module.exports = { authorize, source, hooks };
