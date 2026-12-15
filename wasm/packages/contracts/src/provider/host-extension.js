'use strict';

// Data-only contract. Selected lowerers remain trusted build dependencies.
const { sha256Hex: hash } = require('../sha256');
const VERSION = 'pulse.host-extension.v1';
const ADMISSION_VERSION = 'pulse.host-extension-admission.v1';
const POLICY_VERSION = 'pulse.host-extension-import-policy.v1';
const TERMINAL_SERVICE = 'terminal-request-backend.v1';
const KIND = 'host-extension';
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const identity = value => JSON.stringify(stable(value));
const compare = (left, right) => left < right ? -1 : left > right ? 1 : 0;
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function fail(code, message, operation) {
  const error = new TypeError(message);
  error.code = 'PULSE_HOST_EXTENSION_' + code;
  error.detail = freeze(operation ? { package: operation.package, contractId: operation.contractId,
    operation: operation.operation, loc: operation.source || operation.loc || null } : {});
  throw error;
}
function record(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('INVALID', 'Host contribution must contain plain data records.');
  for (const key of Reflect.ownKeys(value)) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!keys.includes(key) || !property.enumerable || !Object.hasOwn(property, 'value')) fail('INVALID', 'Host contribution has an unknown or executable field.');
  }
}
function text(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,255}$/.test(value)) fail('INVALID', 'Host contribution identity must be a bounded static identifier.');
  return value;
}
function list(value, maximum = 64) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > maximum || Reflect.ownKeys(value).length !== value.length + 1) fail('INVALID', 'Host contribution list is invalid or exceeds its bound.');
  for (let index = 0; index < value.length; index++) {
    const property = Object.getOwnPropertyDescriptor(value, String(index));
    if (!property || !property.enumerable || !Object.hasOwn(property, 'value')) fail('INVALID', 'Host contribution lists cannot contain accessors.');
  }
  return value;
}
const returning = require('./returning')({ fail, freeze, hash, identity, compare, record, list, text, signature });
const RETURNING_SERVICE = returning.service;
// Namespace reservation only. No operation schema or signature is inferred
// from a host module, and baseline / terminal imports cannot grant it.
const returningOnly = item => item.module === 'fastly_cache';
const supported = service => service === TERMINAL_SERVICE || service === RETURNING_SERVICE;

function normalizeAdmission(value, target) {
  record(value, ['version', 'protocols', 'services']);
  if (value.version !== ADMISSION_VERSION) fail('PROTOCOL', 'Unsupported host contribution admission version.');
  const unique = values => { const result = list(values).map(text); if (new Set(result).size !== result.length) fail('CONFLICT', 'Duplicate host contribution admission declaration.'); return result.sort(); };
  const protocols = unique(value.protocols), services = unique(value.services);
  if (protocols.some(protocol => protocol !== VERSION) || services.some(service => !supported(service)))
    fail('PROTOCOL', 'Unsupported host contribution protocol or service.');
  if (target && services.includes(RETURNING_SERVICE)) returning.assertTarget(target);
  return freeze({ version: ADMISSION_VERSION, protocols, services });
}
function signature(value) {
  record(value, ['module', 'name', 'parameters', 'results']);
  function types(values, max) { return list(values, max).map(type => {
    if (!['i32', 'i64', 'f32', 'f64'].includes(type)) fail('SIGNATURE', 'Host contributions require MVP scalar function signatures.'); return type;
  }); }
  return { module: text(value.module), name: text(value.name), parameters: types(value.parameters, 32), results: types(value.results, 1) };
}
function normalizeContribution(value, authority) {
  record(value, ['version', 'id', 'kind', 'mediaType', 'package', 'contractId', 'data']);
  if (value.version !== VERSION) fail('PROTOCOL', 'Unsupported host contribution protocol version.');
  if (value.kind !== KIND || value.mediaType !== 'text/assemblyscript') fail('INVALID', 'Host contribution must carry generated AssemblyScript.');
  const owner = text(value.package), contractId = text(value.contractId), id = text(value.id);
  if (!id.startsWith(owner + ':') || id.length <= owner.length + 1
    || authority && (owner !== authority.npmPackage || contractId !== authority.contractId)) fail('OWNER', 'Host contribution must belong to its selected package and contract authority.');
  const data = value.data;
  record(data, ['target', 'operation', 'service', 'source', 'sha256', 'entry', 'imports', 'definition', 'runtime']);
  record(data.target, ['provider', 'target', 'targetId']);
  const target = { provider: text(data.target.provider), target: text(data.target.target), targetId: text(data.target.targetId) };
  if (target.target !== 'native') fail('TARGET', 'This host contribution protocol supports Native generated source only.');
  const source = data.source;
  // v1 carries self-contained generated source only, never a filesystem path or
  // export resolver. Module syntax is deliberately excluded even in comments.
  if (typeof source !== 'string' || !source || source.length > 65536 || new TextEncoder().encode(source).length > 65536
    || /\b(?:import|export)\b|\b__(?:pulse_|Pulse)/.test(source)) fail('SOURCE', 'Host contribution source must be bounded and self-contained, without module imports, exports or provider-private identifiers.');
  if (data.sha256 !== hash(source)) fail('SOURCE', 'Host contribution source digest does not match.');
  if (typeof data.entry !== 'string' || !/^__[A-Za-z][A-Za-z0-9_]{0,127}$/.test(data.entry) || /^__(?:pulse_|Pulse)/.test(data.entry)) fail('SOURCE', 'Host contribution entry must be a package-owned static source symbol.');
  if (!supported(data.service)) fail('PROTOCOL', 'Unsupported host contribution service.');
  const imports = list(data.imports).map(signature).sort((a,b) => compare(identity(a), identity(b)));
  if (!imports.length || new Set(imports.map(i => identity([i.module, i.name]))).size !== imports.length) fail('CONFLICT', 'Host contribution imports must have unique module/name identities.');
  let definition;
  if (data.service === RETURNING_SERVICE) {
    definition = returning.check(data, imports);
    returning.checkRuntime(data);
  } else if (Object.hasOwn(data, 'definition') || Object.hasOwn(data, 'runtime')) fail('PROTOCOL', 'Only returning contributions carry a definition.');
  else if (imports.some(returningOnly)) fail('IMPORT', 'Reserved imports require the returning service.');
  return freeze({ version: VERSION, id, kind: KIND, mediaType: 'text/assemblyscript', package: owner, contractId,
    data: { target, operation: text(data.operation), service: text(data.service), source, sha256: data.sha256, entry: data.entry, imports,
      ...(definition ? { definition } : {}), ...(data.runtime === undefined ? {} : { runtime: data.runtime }) } });
}
// Validate the reserved carrier before generic cloning can erase malformed
// descriptors. Other artifact kinds retain their existing package contract.
function normalizeArtifacts(values, authority) {
  let contributions = 0;
  return list(values, Number.MAX_SAFE_INTEGER).map(value => {
    const property = value && Object.getOwnPropertyDescriptor(value, 'kind');
    if (!property || !property.enumerable || !Object.hasOwn(property, 'value'))
      fail('INVALID', 'Realization artifacts require a static kind.');
    if (property.value !== KIND) return value;
    if (++contributions > 256) fail('INVALID', 'Host contribution candidates exceed their bound.');
    return normalizeContribution(value, authority);
  });
}
const operationKey = operation => identity([operation.package, operation.contractId, operation.operation]);
function matches(operation, artifact) { return artifact.kind === KIND && operationKey(operation) === operationKey({ ...artifact, operation: artifact.data.operation }); }
function select(operations, artifacts, target = {}, reader) {
  const used = operations.filter(operation => operation.kind === 'host.extension');
  if (!used.length) return freeze([]);
  const candidates = normalizeArtifacts(artifacts).filter(a => a.kind === KIND);
  const ids = new Set();
  for (const artifact of candidates) { if (ids.has(artifact.id)) fail('CONFLICT', 'Duplicate host contribution identity.', used[0]); ids.add(artifact.id); }
  const admission = target.hostExtensions && normalizeAdmission(target.hostExtensions);
  const selected = new Map(), owners = new Map();
  for (const operation of used) {
    const key = identity([operation.package, operation.operation]);
    if (owners.has(key) && owners.get(key) !== operation.contractId) fail('OWNER', 'A package operation cannot have multiple contract owners.', operation);
    owners.set(key, operation.contractId);
  }
  for (const operation of used) {
    const owned = candidates.filter(a => matches(operation, a));
    const compatible = owned.filter(a => a.data.target.provider === target.provider && a.data.target.target === target.target && a.data.target.targetId === target.targetId);
    if (!compatible.length || !admission) fail('TARGET', `${operation.package}.${operation.operation} is not implemented for this host (${target.targetId || 'unspecified'}).`, operation);
    if (compatible.length !== 1) fail('CONFLICT', 'A used package operation requires exactly one compatible host contribution.', operation);
    const artifact = compatible[0];
    if (!admission.protocols.includes(artifact.version) || !admission.services.includes(artifact.data.service)) fail('PROTOCOL', 'Selected provider does not admit the contribution protocol and service.', operation);
    selected.set(operationKey(operation), artifact);
  }
  const result = [...selected.values()].sort((a,b) => compare(a.id, b.id));
  if (new Set(result.map(a => a.data.entry)).size !== result.length) fail('CONFLICT', 'Selected host contribution source entry symbols collide.', used[0]);
  const rows = result.map(descriptorFor);
  checkServices(rows);
  if (result[0].data.service === RETURNING_SERVICE) {
    returning.assertTarget(target);
    returning.waitImports(rows, reader);
    for (const operation of used) returning.checkEffect(operation, selected.get(operationKey(operation)).data.definition);
  }
  return freeze(result);
}
function descriptorFor(a) {
  const { operation, target, service, entry, sha256 } = a.data;
  return { id: a.id, package: a.package, contractId: a.contractId, version: a.version,
    operation, target, service, entry, sha256, ...(a.data.definition ? { definition: a.data.definition } : {}) };
}
function checkServices(rows) {
  if (!rows.some(row => row.service === RETURNING_SERVICE)) return;
  if (rows.some(row => row.service !== RETURNING_SERVICE))
    fail('CONFLICT', 'Terminal and returning services cannot share one plan.');
  const [owner] = rows;
  if (rows.some(row => row.package !== owner.package || row.contractId !== owner.contractId))
    fail('OWNER', 'Returning operations must share one package and contract owner.');
  if (new Set(rows.map(row => row.operation)).size !== rows.length)
    fail('CONFLICT', 'Only one contribution may own each returning operation.');
  returning.checkSet(rows);
}
function baselineImport(value) {
  record(value, ['module', 'name', 'kind']);
  if (!['function', 'table', 'memory', 'global'].includes(value.kind))
    fail('IMPORT', 'Provider baseline imports require an explicit MVP import kind.');
  // Provider import names are Wasm names, not package identifiers.
  for (const key of ['module', 'name']) if (typeof value[key] !== 'string')
    fail('IMPORT', 'Provider baseline imports require string module/name identities.');
  return { module: value.module, name: value.name, kind: value.kind };
}
function composeImportPolicy(baseline, selected) {
  selected = list(selected, 256).map(a => normalizeContribution(a));
  if (new Set(selected.map(a => a.id)).size !== selected.length
    || new Set(selected.map(a => a.data.entry)).size !== selected.length)
    fail('CONFLICT', 'Selected host contribution identities and entry symbols must be unique.');
  const contributions = selected.map(descriptorFor).sort((a,b) => compare(a.id, b.id));
  checkServices(contributions);
  const baselineImports = list(baseline, 4096).map(baselineImport)
    .sort((a,b) => compare(identity(a), identity(b)));
  if (baselineImports.some(returningOnly)) fail('IMPORT', 'The provider baseline cannot authorize returning-only imports.');
  if (new Set(baselineImports.map(identity)).size !== baselineImports.length)
    fail('CONFLICT', 'Duplicate provider baseline import.');
  const ceiling = new Set(baselineImports.map(i => identity([i.module, i.name])));
  const declarations = new Map();
  for (const artifact of selected) for (const declaration of artifact.data.imports) {
    const key = identity([declaration.module, declaration.name]);
    if (ceiling.has(key)) fail('CONFLICT', 'A host contribution cannot redeclare a provider baseline import.');
    const prior = declarations.get(key);
    if (prior && identity(prior) !== identity(declaration)) fail('SIGNATURE', 'Selected host contributions declare conflicting ABI signatures.');
    declarations.set(key, declaration);
  }
  const descriptor = {
    version: POLICY_VERSION, baselineSha256: hash(identity(baselineImports)),
    contributions,
    imports: [...declarations.values()].sort((a,b)=>compare(identity(a), identity(b)))
  };
  return freeze({ ...descriptor, sha256: hash(identity(descriptor)), permittedImports: [
    ...baselineImports, ...descriptor.imports.map(i=>({module:i.module,name:i.name,kind:'function'}))
  ].sort((a,b)=>compare(identity(a), identity(b))) });
}
// Validate actual binary signatures and the entire admitted ceiling. Declared
// permission is computed before this function sees any observed import.
function validateImportPolicy(policy) {
  record(policy, ['version', 'baselineSha256', 'contributions', 'imports', 'sha256', 'permittedImports']);
  list(policy.imports, 16384).forEach(signature);
  list(policy.contributions, 256).forEach(value => {
    record(value, ['id', 'package', 'contractId', 'version', 'operation', 'target', 'service', 'entry', 'sha256', 'definition']);
    if (value.service !== RETURNING_SERVICE && Object.hasOwn(value, 'definition')) fail('PROTOCOL', 'Unexpected returning definition.');
    for (const key of ['id', 'package', 'contractId', 'operation', 'entry']) text(value[key]);
    record(value.target, ['provider', 'target', 'targetId']);
    for (const key of ['provider', 'target', 'targetId']) text(value.target[key]);
    if (value.version !== VERSION || !supported(value.service) || value.target.target !== 'native'
      || !value.id.startsWith(value.package + ':') || value.id.length <= value.package.length + 1 || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256))
      fail('IMPORT', 'Invalid host contribution policy identity.');
    // Validate nested records before canonical hashing reads any values.
    if (value.service === RETURNING_SERVICE) returning.check(value);
  });
  list(policy.permittedImports, 20480).forEach(baselineImport);
  const descriptor = { version: policy.version, baselineSha256: policy.baselineSha256, contributions: policy.contributions, imports: policy.imports };
  const keys = new Set(policy.imports.map(i => identity([i.module, i.name])));
  const baseline = policy.permittedImports.filter(i => !keys.has(identity([i.module, i.name])));
  const expected = [...baseline, ...policy.imports.map(i => ({module:i.module, name:i.name, kind:'function'}))].sort((a,b)=>compare(identity(a), identity(b)));
  if (policy.version !== POLICY_VERSION || hash(identity(descriptor)) !== policy.sha256
    || hash(identity(baseline)) !== policy.baselineSha256 || identity(expected) !== identity(policy.permittedImports))
    fail('IMPORT', 'Host contribution import policy identity does not match its contents.');
  if (baseline.some(returningOnly) || new Set(baseline.map(identity)).size !== baseline.length
    || keys.size !== policy.imports.length || ['id', 'entry'].some(field =>
      new Set(policy.contributions.map(row => row[field])).size !== policy.contributions.length))
    fail('IMPORT', 'Duplicate policy identity or reserved baseline import.');
  checkServices(policy.contributions);
  if (policy.contributions.some(row => row.service === RETURNING_SERVICE)) {
    const required = new Map();
    for (const row of policy.contributions) {
      for (const item of row.definition.imports) {
        const key = identity([item.module, item.name]);
        if (required.has(key) && identity(required.get(key)) !== identity(item))
          fail('SIGNATURE', 'Conflicting returning import signatures.');
        required.set(key, item);
      }
    }
    const signatures = [...required.values()].sort((a,b) => compare(identity(a), identity(b)));
    if (identity(signatures) !== identity(policy.imports)) fail('SIGNATURE', 'Returning import policy does not match the selected operations.');
  } else if (policy.imports.some(returningOnly)) {
    fail('IMPORT', 'Reserved imports require the returning service.');
  }
}
function auditWasm(bytes, policy, reader) {
  validateImportPolicy(policy);
  if (!WebAssembly.validate(bytes)) fail('SIGNATURE', 'Host contribution artifact is not valid Wasm.');
  bytes = bytes instanceof ArrayBuffer ? new Uint8Array(bytes)
    : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 8, limit = bytes.length;
  const types = [], imports = [];
  const byte = () => { if (p >= limit) fail('SIGNATURE', 'Truncated Wasm signature section.'); return bytes[p++]; };
  const leb = () => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const next = byte();
      value += (next & 127) * 2 ** shift;
      if (!(next & 128)) {
        if (value > 0xffffffff) fail('SIGNATURE', 'Invalid Wasm integer.');
        return value;
      }
    }
    fail('SIGNATURE', 'Invalid Wasm integer.');
  };
  const name = () => {
    const length = leb();
    if (length > limit - p) fail('SIGNATURE', 'Truncated Wasm import name.');
    const value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(p, p + length));
    p += length;
    return value;
  };
  const vector = () => {
    const length = leb();
    if (length > limit - p) fail('SIGNATURE', 'Invalid Wasm signature vector.');
    return Array.from({ length }, () => byte());
  };
  while (p < bytes.length) {
    limit = bytes.length;
    const id = byte(), size = leb(), end = p + size;
    if (end > bytes.length) fail('SIGNATURE', 'Truncated Wasm section.');
    limit = end;
    if (id === 1) for (let count = leb(); count > 0; count--) {
      if (byte() !== 0x60) fail('SIGNATURE', 'Unsupported Wasm type.');
      types.push([vector(), vector()]);
    }
    if (id === 2) for (let count = leb(); count > 0; count--) {
      const module = name(), field = name(), kind = byte();
      const row = { module, name: field, kind: ['function', 'table', 'memory', 'global'][kind] };
      const limits = () => {
        const flags = byte();
        if (flags > 1) fail('IMPORT', 'Unsupported non-MVP import limits.');
        leb(); if (flags === 1) leb();
      };
      if (kind === 0) row.signature = types[leb()];
      else if (kind === 1) {
        if (byte() !== 0x70) fail('IMPORT', 'Unsupported non-MVP table import.');
        limits();
      } else if (kind === 2) limits();
      else if (kind === 3) {
        if (![127, 126, 125, 124].includes(byte()) || byte() > 1)
          fail('IMPORT', 'Unsupported non-MVP global import.');
      } else fail('IMPORT', 'Unsupported Wasm import kind.');
      imports.push(row);
    }
    p = end;
  }
  const readiness = returning.waitImports(policy.contributions, reader, imports);
  const permitted = new Set(policy.permittedImports.map(i => identity([i.module, i.name, i.kind])));
  const uniqueImports = new Set(policy.contributions[0]?.service === RETURNING_SERVICE
    ? policy.imports.map(item => identity([item.module, item.name])) : []);
  const observed = new Map();
  for (const row of imports) {
    const key = identity([row.module, row.name]);
    if (!permitted.has(identity([row.module, row.name, row.kind]))) fail('IMPORT', 'Emitted Wasm imports exceed the admitted host contribution ceiling.');
    if (row.kind !== 'function') continue;
    if (uniqueImports.has(key) && observed.has(key)) fail('IMPORT', 'Duplicate returning function import.');
    if (observed.has(key) && identity(observed.get(key)) !== identity(row.signature)) {
      fail('SIGNATURE', 'Emitted imports have conflicting ABI signatures.');
    }
    observed.set(key, row.signature);
  }
  const codes = { i32: 127, i64: 126, f32: 125, f64: 124 };
  for (const declaration of [...policy.imports, ...readiness]) {
    const actual = observed.get(identity([declaration.module, declaration.name]));
    const expected = [declaration.parameters.map(type => codes[type]), declaration.results.map(type => codes[type])];
    if (identity(actual) !== identity(expected)) fail('SIGNATURE', 'Emitted import is missing or has a conflicting ABI signature.');
  }
  return freeze({ policySha256: policy.sha256,
    observedImports: imports.map(row => ({ ...row })) });
}

module.exports = Object.freeze({ VERSION, ADMISSION_VERSION, POLICY_VERSION, TERMINAL_SERVICE, RETURNING_SERVICE, returning, KIND,
  normalizeAdmission, normalizeContribution, normalizeArtifacts, select, matches, composeImportPolicy, validateImportPolicy, auditWasm, fail });
