'use strict';

// A closed ABI for returning effects. The v1 carrier still transports inline
// source. Reconstructing these declarations also lets source-free replay check
// the calling convention without importing the package or its provider.
module.exports = function cacheText({ fail, freeze, hash, identity, compare }) {
  const service = 'cache-text.v1';
  const target = freeze({ provider: 'fastly', target: 'native', targetId: 'fastly-compute-native' });
  // Status is the discriminator. Each row lists only the additional fields.
  const bypass = { reason: ['disabled', 'stale', 'unavailable', 'too-large'] };
  const error = {
    code: ['key', 'ttl', 'utf8', 'claim', 'budget', 'lookup', 'state', 'read', 'insert', 'write', 'cancel', 'close'],
    outcome: ['not-written', 'committed', 'unknown']
  };
  const operations = freeze({
    lookup: {
      inputs: ['key'], result: { hit: { text: 'string' }, miss: { claim: 'string' }, bypass, error },
      // An unfilled miss still needs cancellation at invocation close.
      abi: { transaction_lookup: 5, get_state: 2, get_body: 4, transaction_cancel: 1, close: 1 }
    },
    fill: {
      inputs: ['key', 'claim', 'text', 'ttlSeconds'], result: { filled: {}, bypass, error },
      abi: { transaction_insert: 4 }
    },
    cancel: {
      inputs: ['key', 'claim'], result: { cancelled: {}, error },
      abi: { transaction_cancel: 1 }
    }
  });
  function assertTarget(value) {
    if (Object.keys(target).some(key => value[key] !== target[key]) || value.automaticFallback === true)
      fail('TARGET', 'The returning cache service requires the exact Fastly Native target.');
  }
  function binding(operation, entry) {
    if (typeof operation !== 'string' || !Object.hasOwn(operations, operation))
      fail('PROTOCOL', 'Unknown cache text operation.');
    if (typeof entry !== 'string' || !/^__[A-Za-z][A-Za-z0-9_]{0,127}$/.test(entry) || /^__(?:pulse_|Pulse)/.test(entry))
      fail('SOURCE', 'Invalid cache declaration entry.');
    const { inputs, result, abi } = operations[operation];
    const imports = Object.entries(abi).map(([name, arity]) => ({
      module: 'fastly_cache', name, parameters: Array(arity).fill('i32'), results: ['i32']
    }));
    const declarations = imports.map(({ name, parameters }, i) => {
      const args = parameters.map((type, index) => 'a' + index + ': ' + type).join(', ');
      return `@external("fastly_cache", "${name}") declare function ${i ? entry + '_' + name : entry}(${args}): i32`;
    });
    // The operation's local object result is part of the source identity.
    const source = `// ${service} ${operation}(${inputs.join(',')}) -> object.status ${identity(result)}\n${declarations.join('\n')}\n`;
    return freeze({ service, target, operation, entry, source, sha256: hash(source),
      imports: imports.sort((a,b) => compare(identity(a), identity(b))) });
  }
  function checkSet(rows) {
    if (!rows.some(row => row.operation === 'lookup'))
      fail('PLACEMENT', 'A cache claim requires an admitted lookup.');
    const symbols = new Set();
    for (const row of rows) {
      if (!Object.hasOwn(operations, row.operation)) fail('PROTOCOL', 'Unknown cache text operation.');
      for (const [index, name] of Object.keys(operations[row.operation].abi).entries()) {
        const symbol = index ? row.entry + '_' + name : row.entry;
        if (symbols.has(symbol)) fail('CONFLICT', 'Cache declarations have overlapping source symbols.');
        symbols.add(symbol);
      }
    }
  }
  function check(row, imports) {
    assertTarget(row.target);
    const expected = binding(row.operation, row.entry);
    if (row.sha256 !== expected.sha256) fail('SOURCE', 'Cache declaration digest does not match its operation.');
    if (imports && identity(imports) !== identity(expected.imports))
      fail('SIGNATURE', 'Cache operation requires its exact ABI declarations.');
    return expected.imports;
  }
  function checkPackageEffects(effects, artifacts) {
    for (const artifact of artifacts) {
      if (artifact.kind !== 'host-extension' || artifact.data.service !== service) continue;
      const { operation } = artifact.data;
      const inputs = operations[operation].inputs.map((name, i) => ({
        name, argumentIndex: i + 1, source: 'package-call-argument'
      }));
      for (const e of effects) {
        if (e.kind !== 'host.extension' || e.package !== artifact.package || e.contractId !== artifact.contractId
          || e.operation !== operation) continue;
        if (e.providerKind !== 'host-extension' || e.capability !== 'host.extension'
          || identity(e.providerRequirements) !== identity(['host.extension'])
          || e.result !== 'object' || e.placement !== 'variable' || identity(e.runtimeInputs) !== identity(inputs)
          || identity(e.resource) !== identity({ kind: 'literal', value: service }) || identity(e.payload) !== '{}')
          fail('PLACEMENT', 'Cache package effects require the declared runtime arguments and a bound object result.');
      }
    }
  }
  // The compiler has replaced argument indices by ordered expressions here.
  // Check both the static resource and the exact runtime channel.
  function checkEffect(effect) {
    const reject = () => fail('PLACEMENT', 'Cache calls require ordered runtime inputs and an ungrouped local object result.', effect);
    const result = effect.result;
    if (effect.kind !== 'host.extension' || effect.providerKind !== 'host-extension'
      || effect.capability !== 'host.extension' || effect.grouped !== false || effect.groupIndex != null
      || effect.declaredResult !== 'object' || effect.decoder != null || result?.mode !== 'bind'
      || typeof result.localId !== 'string' || !result.localId || typeof result.localName !== 'string' || !result.localName
      || !['unknown', 'object'].includes(result.valueKind) || result.decoder != null
      || !Object.hasOwn(operations, effect.operation)
      || identity(effect.resource) !== identity({ kind: 'literal', value: service })
      || !Array.isArray(effect.inputs) || effect.inputs.length !== 3) reject();
    function fields(index, name, keys) {
      const input = effect.inputs[index];
      const entries = input?.value?.entries;
      if (input?.name !== name || input.value?.kind !== 'object' || !Array.isArray(entries)
        || entries.length !== keys.length) reject();
      return keys.map((key, i) => {
        const field = entries[i];
        if (field?.kind !== 'property' || field.key?.kind !== 'literal' || field.key.value !== key || !field.value) reject();
        return field.value;
      });
    }
    const [kind, value] = fields(0, 'resource', ['kind', 'value']);
    if (kind.kind !== 'literal' || kind.value !== 'literal' || value.kind !== 'literal' || value.value !== service) reject();
    fields(1, 'payload', []);
    const names = operations[effect.operation].inputs;
    const args = fields(2, 'invocation', names);
    for (const [i, name] of names.entries()) {
      const arg = args[i];
      if (name === 'claim') {
        if (arg.kind !== 'property' || arg.property !== 'claim' || arg.object?.kind !== 'local') reject();
      } else {
        const type = name === 'ttlSeconds' ? 'number' : 'string';
        if (!arg.kind || arg.valueKind !== type || (arg.kind === 'literal' && typeof arg.value !== type)) reject();
      }
    }
    return args[1]?.object.id;
  }
  return freeze({ service, target, operations, binding, check, checkSet, checkPackageEffects, assertTarget, checkEffect,
    implementation: 'fastly.native.cache-text.v1' });
};
