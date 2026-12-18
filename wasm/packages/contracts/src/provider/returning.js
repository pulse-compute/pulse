'use strict';

// The package owns the vocabulary. The carrier enforces a bounded, replayable
// data contract and reconstructs declarations without executing package code.
module.exports = function returning({ fail, freeze, hash, identity, compare, record, list, text, signature }) {
  const service = 'returning.v1';
  const waitVersion = 'bounded-wait.v1';
  // These are provider imports, never package grants. The version fixes their
  // ABI for binary audit and for replay without loading provider code.
  const readiness = freeze([
    { module: 'fastly_async_io', name: 'select', parameters: ['i32', 'i32', 'i32', 'i32'], results: ['i32'] },
    { module: 'wasi_snapshot_preview1', name: 'clock_time_get', parameters: ['i32', 'i64', 'i32'], results: ['i32'] }
  ]);
  const probe = freeze({ module: 'fastly_async_io', name: 'is_ready', parameters: ['i32', 'i32'], results: ['i32'] });
  const matches = expected => item => item.module === expected.module && item.name === expected.name;
  const providerOwned = item => matches(probe)(item) || readiness.some(matches(item));
  // The reader supplies its own supported version, independently of the
  // package and installed contracts. Older callers omit it and fail closed.
  function waitImports(rows, reader, observed = []) {
    if (!rows.some(row => row.definition?.wait)) return [];
    if (reader?.returningWait !== waitVersion)
      fail('TARGET', 'This reader does not support the selected bounded returning wait.');
    // Other provider features may independently select the optional probe.
    return observed.some(matches(probe)) ? [...readiness, probe] : readiness;
  }
  const target = freeze({ provider: 'fastly', target: 'native', targetId: 'fastly-compute-native' });
  function assertTarget(value) {
    if (Object.keys(target).some(key => value[key] !== target[key]) || value.automaticFallback === true)
      fail('TARGET', 'Returning effects require the exact Fastly Native target.');
  }
  function identifier(value) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(text(value))) fail('INVALID', 'Invalid returning operation identifier.');
    return value;
  }
  function unique(rows, key) {
    if (new Set(rows.map(key)).size !== rows.length) fail('CONFLICT', 'Duplicate returning definition field.');
    return rows;
  }
  function scalar(type) {
    if (!['string', 'number', 'boolean'].includes(type)) fail('INVALID', 'Unsupported returning scalar.');
    return type;
  }
  function input(row) {
    record(row, ['name', 'type', 'from', 'field']);
    const value = { name: identifier(row.name), type: scalar(row.type) };
    if (Object.hasOwn(row, 'from') || Object.hasOwn(row, 'field')) {
      value.from = identifier(row.from);
      value.field = identifier(row.field);
    }
    return value;
  }
  function variant(row) {
    record(row, ['status', 'fields']);
    const fields = list(row.fields, 16).map(field => {
      record(field, ['name', 'type', 'values']);
      const value = { name: identifier(field.name), type: scalar(field.type) };
      if (value.name === 'status') fail('INVALID', 'The discriminator cannot be redeclared.');
      if (Object.hasOwn(field, 'values')) {
        value.values = unique(list(field.values, 32).map(text), v => v);
        if (!value.values.length || value.type !== 'string') fail('INVALID', 'Expected a nonempty string enumeration.');
      }
      return value;
    });
    return { status: text(row.status), fields: unique(fields, f => f.name) };
  }
  function normalizeWait(wait) {
    record(wait, ['version', 'capMs', 'reserveMs']);
    if (!Object.hasOwn(wait, 'version') || wait.version !== waitVersion) fail('PROTOCOL', 'Unsupported returning wait version.');
    for (const key of ['capMs', 'reserveMs']) {
      if (!Object.hasOwn(wait, key) || !Number.isInteger(wait[key]) || wait[key] < 0 || wait[key] > 30000)
        fail('INVALID', 'Returning wait cap and reserve must be whole milliseconds from 0 to 30000.');
    }
    return { version: waitVersion, capMs: wait.capMs, reserveMs: wait.reserveMs };
  }
  function normalize(def) {
    record(def, ['id', 'operation', 'inputs', 'variants', 'imports', 'runtimeSha256', 'wait']);
    if (!/^[a-z][a-z0-9.-]*\.v[1-9][0-9]*$/.test(text(def.id)))
      fail('PROTOCOL', 'Returning definitions require a versioned package service identifier.');
    const inputs = unique(list(def.inputs, 16).map(input), i => i.name);
    const variants = unique(list(def.variants, 16).map(variant), v => v.status);
    const imports = unique(list(def.imports).map(signature), i => identity([i.module, i.name]));
    if (!inputs.length || !variants.length || !imports.length) fail('INVALID', 'Incomplete returning operation definition.');
    for (const item of imports) identifier(item.name);
    const result = { id: def.id, operation: identifier(def.operation), inputs, variants, imports };
    if (Object.hasOwn(def, 'wait')) {
      result.wait = normalizeWait(def.wait);
      if (imports.some(providerOwned)) fail('CONFLICT', 'Returning wait imports belong to the provider.');
    }
    if (Object.hasOwn(def, 'runtimeSha256')) {
      if (typeof def.runtimeSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(def.runtimeSha256))
        fail('SOURCE', 'Invalid returning implementation digest.');
      result.runtimeSha256 = def.runtimeSha256;
    }
    return result;
  }
  const symbol = (entry, name, index) => index ? entry + '_' + name : entry;
  function runtimeDigest(source) {
    if (typeof source !== 'string' || !source.trim() || source.length > 65536
      || new TextEncoder().encode(source).length > 65536
      || /\b(?:import|export|declare)\b|@|\b__(?:pulse_|Pulse)|\x00/.test(source))
      fail('SOURCE', 'Returning code must be bounded self-contained AssemblyScript without external declarations or private provider references.');
    return hash(source);
  }
  function binding(value, entry, runtime) {
    if (typeof entry !== 'string' || !/^__[A-Za-z][A-Za-z0-9_]{0,127}$/.test(entry) || /^__(?:pulse_|Pulse)/.test(entry))
      fail('SOURCE', 'Invalid returning declaration entry.');
    const definition = normalize(value);
    if (runtime !== undefined) {
      const digest = runtimeDigest(runtime);
      if (definition.wait && definition.runtimeSha256 && definition.runtimeSha256 !== digest)
        fail('SOURCE', 'Returning implementation does not match its declaration.');
      definition.runtimeSha256 = digest;
    }
    if (definition.wait && !definition.runtimeSha256)
      fail('SOURCE', 'A bounded returning wait requires a package implementation digest.');
    const declarations = definition.imports.map(({ module, name, parameters, results }, i) => {
      const args = parameters.map((type, index) => 'a' + index + ': ' + type).join(', ');
      return `@external("${module}", "${name}") declare function ${symbol(entry, name, i)}(${args}): ${results[0] || 'void'}`;
    });
    const source = `// ${service} ${identity(definition)}\n${declarations.join('\n')}\n`;
    if (new TextEncoder().encode(source).length > 65536 || /\b(?:import|export)\b|\b__(?:pulse_|Pulse)/.test(source))
      fail('SOURCE', 'Invalid returning declaration source.');
    return freeze({ service, target, operation: definition.operation, definition, entry, source, sha256: hash(source),
      ...(runtime === undefined ? {} : { runtime }),
      imports: definition.imports.slice().sort((a,b) => compare(identity(a), identity(b))) });
  }
  function check(row, imports) {
    assertTarget(row.target);
    const expected = binding(row.definition, row.entry);
    if (row.operation !== expected.operation) fail('PROTOCOL', 'Operation differs from its package definition.');
    if (row.sha256 !== expected.sha256) fail('SOURCE', 'Returning declaration digest does not match its operation.');
    if (imports && identity(imports) !== identity(expected.imports))
      fail('SIGNATURE', 'Returning operation requires its exact ABI declarations.');
    return expected.definition;
  }
  function checkRuntime(data) {
    const expected = data.definition.runtimeSha256;
    if (Object.hasOwn(data, 'runtime') ? runtimeDigest(data.runtime) !== expected : expected !== undefined)
      fail('SOURCE', 'Returning implementation does not match its declaration.');
  }
  // A project reviews the exact owner, operations, ABI and implementation set.
  // No baseline imports, runtime arguments or use-site ordering in this pin.
  function grant(contributions) {
    return hash(identity({ version: 'pulse.returning-grant.v1',
      contributions: [...contributions].sort((a,b) => compare(a.id,b.id)) }));
  }
  function checkSet(rows) {
    if (rows.some(row => row.definition.wait) && rows.some(row => row.definition.imports.some(providerOwned)))
      fail('CONFLICT', 'Returning wait imports belong to the provider.');
    const symbols = new Set();
    for (const row of rows) {
      if (row.definition.id !== rows[0].definition.id) fail('CONFLICT', 'Cannot mix returning services.');
      const suffixes = ['_run', '_dispose', '_dispatch'];
      if (row.definition.wait) suffixes.push('_skip');
      if (row.definition.runtimeSha256) for (const suffix of suffixes) {
        if (symbols.has(row.entry + suffix)) fail('CONFLICT', 'Returning execution symbols overlap.');
        symbols.add(row.entry + suffix);
      }
      for (const [index, item] of row.definition.imports.entries()) {
        const name = symbol(row.entry, item.name, index);
        if (symbols.has(name)) fail('CONFLICT', 'Returning declarations have overlapping source symbols.');
        symbols.add(name);
      }
      for (const input of row.definition.inputs) if (input.from) {
        const producer = rows.find(r => r.operation === input.from);
        if (!producer || producer === row || !producer.definition.variants.some(v =>
          v.fields.some(f => f.name === input.field && f.type === input.type)))
          fail('PLACEMENT', 'Returning input requires a matching producer field.');
      }
    }
  }
  function checkPackageEffects(effects, artifacts) {
    for (const artifact of artifacts) {
      if (artifact.kind !== 'host-extension' || artifact.data.service !== service) continue;
      const { operation, definition } = artifact.data;
      const inputs = definition.inputs.map(({ name }, i) => ({
        name, argumentIndex: i + 1, source: 'package-call-argument'
      }));
      for (const e of effects) {
        if (e.kind !== 'host.extension' || e.package !== artifact.package || e.contractId !== artifact.contractId
          || e.operation !== operation) continue;
        if (e.providerKind !== 'host-extension' || e.capability !== 'host.extension'
          || identity(e.providerRequirements) !== identity(['host.extension'])
          || e.result !== 'object' || e.placement !== 'variable' || identity(e.runtimeInputs) !== identity(inputs)
          || identity(e.resource) !== identity({ kind: 'literal', value: definition.id }) || identity(e.payload) !== '{}')
          fail('PLACEMENT', 'Returning package effects require the declared runtime arguments and a bound object result.');
      }
    }
  }
  // The compiler has replaced argument indices by ordered expressions here.
  // Check both the static resource and the exact runtime channel.
  function checkEffect(effect, definition) {
    const reject = () => fail('PLACEMENT', 'Returning calls require ordered runtime inputs and an ungrouped local object result.', effect);
    const result = effect.result;
    if (effect.kind !== 'host.extension' || effect.providerKind !== 'host-extension'
      || effect.capability !== 'host.extension' || effect.grouped !== false || effect.groupIndex != null
      || effect.declaredResult !== 'object' || effect.decoder != null || result?.mode !== 'bind'
      || typeof result.localId !== 'string' || !result.localId || typeof result.localName !== 'string' || !result.localName
      || !['unknown', 'object'].includes(result.valueKind) || result.decoder != null
      || effect.operation !== definition.operation
      || identity(effect.resource) !== identity({ kind: 'literal', value: definition.id })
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
    if (kind.kind !== 'literal' || kind.value !== 'literal' || value.kind !== 'literal' || value.value !== definition.id) reject();
    fields(1, 'payload', []);
    const args = fields(2, 'invocation', definition.inputs.map(i => i.name));
    const references = [];
    for (const [i, { type, from, field }] of definition.inputs.entries()) {
      const arg = args[i];
      if (from) {
        if (arg.kind !== 'property' || arg.property !== field || arg.object?.kind !== 'local') reject();
        references.push({ operation: from, localId: arg.object.id });
      } else if (!arg.kind || arg.valueKind !== type || (arg.kind === 'literal' && typeof arg.value !== type)) reject();
    }
    return references;
  }
  return freeze({ service, target, binding, check, checkRuntime, grant, waitImports, checkSet, checkPackageEffects, assertTarget, checkEffect,
    implementation: 'fastly.native.returning.v1' });
};
