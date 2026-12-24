'use strict';
const { normalizeDiagnostic, sourceLoc } = require('@pulse-compute/wasm-contracts/diagnostics');
const { CANONICAL_PACKAGE_EFFECT_VERSION } = require('@pulse-compute/wasm-contracts/handler/canonical-runtime');
const { PACKAGE_CRYPTO_REQUIREMENT_VERSION } = require('@pulse-compute/wasm-contracts/package/package-contract');
const { S3_PACKAGE, S3_CONTRACT_ID, S3_OPERATIONS, S3_LOWERING_PLAN_VERSION, S3_CRYPTO_ALGORITHMS } = require('@pulse-compute/wasm-contracts/s3/contracts');
const { normalizePutOptions, normalizePutTextOptions, normalizeBodyOptions } = require('./src/provider.js');

function buildS3LoweringPlan(input = {}) {
  const ts = input.typescript || require('typescript');
  const source = input.sourceFile || ts.createSourceFile(input.sourcePath || 'index.ts', input.sourceText || '', ts.ScriptTarget.ES2022, true);
  const namespaces = new Set();
  const diagnostics = [];
  const effects = [];
  const error = (node, suffix, message) => diagnostics.push(normalizeDiagnostic({
    phase: 's3-lowering', severity: 'error', code: `PULSEWASM_S3_${suffix}`, message,
    hint: 'Use a supported s3 call with a literal binding and the documented operation arguments in an awaited handler position.', loc: sourceLoc(source, node)
  }));
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== S3_PACKAGE) continue;
    const named = statement.importClause && statement.importClause.namedBindings;
    if (!named || !ts.isNamedImports(named)) { error(statement, 'IMPORT_UNSUPPORTED', 'Import the named s3 facade.'); continue; }
    for (const entry of named.elements) {
      if ((entry.propertyName || entry.name).text !== 's3') error(entry, 'IMPORT_UNSUPPORTED', 'Only the s3 facade is lowerable.');
      else namespaces.add(entry.name.text);
    }
  }
  function visit(node) {
    if (ts.isIdentifier(node) && namespaces.has(node.text) && !ts.isImportSpecifier(node.parent)) {
      const access = node.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== node || !ts.isCallExpression(access.parent) || access.parent.expression !== access) {
        error(node, 'FACADE_UNSUPPORTED', 'S3 facade methods cannot be detached or aliased.');
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && namespaces.has(node.expression.expression.text)) {
      const method = node.expression.name.text;
      const op = S3_OPERATIONS[method];
      if (!op) { error(node, 'OPERATION_UNSUPPORTED', 'S3 supports head, getText, getBody, putText, putBody, list, delete, copyObject, readPrefix and signUpload.'); return; }
      const optionsInput = ['copyObject', 'readPrefix', 'signUpload'].includes(method);
      const upload = method === 'putBody';
      const put = method === 'putText' || upload;
      const list = method === 'list';
      const body = method === 'getBody';
      let fn = node.parent;
      while (fn && !ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) fn = fn.parent;
      const ctx = fn && fn.parameters[0] && fn.parameters[0].name;
      if (!(optionsInput ? node.arguments.length === 4 : list ? [2, 3].includes(node.arguments.length) : put ? [4, 5].includes(node.arguments.length) : body ? [3, 4].includes(node.arguments.length) : node.arguments.length === 3) || !ctx || !ts.isIdentifier(ctx)
        || !ts.isIdentifier(node.arguments[0]) || node.arguments[0].text !== ctx.text) {
        error(node, 'ARGUMENTS_UNSUPPORTED', 'S3 requires current handler context and literal binding; LIST takes optional runtime options, other operations take a key and documented operation arguments.'); return;
      }
      if (upload) {
        const marker = node.arguments[3];
        if (!ts.isCallExpression(marker) || marker.arguments.length || marker.questionDotToken
          || !ts.isPropertyAccessExpression(marker.expression) || marker.expression.questionDotToken || marker.expression.name.text !== 'body'
          || !ts.isPropertyAccessExpression(marker.expression.expression) || marker.expression.expression.questionDotToken
          || marker.expression.expression.name.text !== 'req' || !ts.isIdentifier(marker.expression.expression.expression)
          || marker.expression.expression.expression.text !== ctx.text || !ts.isAwaitExpression(node.parent)) {
          error(node, 'BODY_UNSUPPORTED', 'Await putBody directly with the inline current request body.'); return;
        }
      }
      const binding = node.arguments[1];
      if (!ts.isStringLiteralLike(binding) || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(binding.text)) {
        error(binding, 'BINDING_UNSUPPORTED', 'S3 binding must be a valid literal logical name.'); return;
      }
      let options = {};
      if (put) {
        const nodeOptions = node.arguments[4];
        try {
          if (nodeOptions) {
            if (!ts.isObjectLiteralExpression(nodeOptions) || nodeOptions.properties.length > (upload ? 1 : 2)) throw new TypeError();
            for (const property of nodeOptions.properties) {
              if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name) && !ts.isStringLiteralLike(property.name)
                || !['contentType', 'ifNoneMatch'].includes(property.name.text) || Object.hasOwn(options, property.name.text)
                || !ts.isStringLiteralLike(property.initializer)) throw new TypeError();
              options[property.name.text] = property.initializer.text;
            }
          }
          options = upload ? normalizePutOptions(options, 'application/octet-stream') : normalizePutTextOptions(options);
        } catch { error(nodeOptions || node, 'OPTIONS_UNSUPPORTED', upload
          ? 'putBody options allow only a literal contentType.'
          : "putText options allow literal contentType and/or ifNoneMatch: '*'."); return; }
      }
      if (body) {
        const nodeOptions = node.arguments[3];
        try {
          if (nodeOptions) {
            if (!ts.isObjectLiteralExpression(nodeOptions) || nodeOptions.properties.length > 3) throw new TypeError();
            for (const property of nodeOptions.properties) {
              if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name) && !ts.isStringLiteralLike(property.name)
                || !['method', 'range', 'ifNoneMatch'].includes(property.name.text) || Object.hasOwn(options, property.name.text)
                || !ts.isStringLiteralLike(property.initializer)) throw new TypeError();
              options[property.name.text] = property.initializer.text;
            }
          }
          options = normalizeBodyOptions(options);
        } catch { error(nodeOptions || node, 'OPTIONS_UNSUPPORTED', 'Body options require literal method, closed byte range and/or one If-None-Match validator.'); return; }
      }
      let placement = '';
      const parent = node.parent;
      if (ts.isAwaitExpression(parent) && ts.isVariableDeclaration(parent.parent)) placement = 'variable';
      if (ts.isPropertyAssignment(parent) && ts.isObjectLiteralExpression(parent.parent)) {
        const call = parent.parent.parent;
        if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)
          && ts.isIdentifier(call.expression.expression) && call.expression.expression.text === ctx.text
          && call.expression.name.text === 'parallel' && ts.isAwaitExpression(call.parent)) placement = 'statement';
      }
      if (!placement) { error(node, 'PLACEMENT_UNSUPPORTED', 'Await S3 into a local variable or a direct keyed ctx.parallel member.'); return; }
      effects.push({
        version: CANONICAL_PACKAGE_EFFECT_VERSION, contractId: S3_CONTRACT_ID, package: S3_PACKAGE, import: S3_PACKAGE,
        ...op, providerKind: 's3', operation: method, placement,
        range: { start: node.getStart(source), end: node.getEnd() },
        resource: { binding: binding.text }, payload: { binding: binding.text, ...(list && node.arguments.length === 2 ? { options: {} } : {}), ...options },
        runtimeInputs: list ? (node.arguments.length === 2 ? [] : [{ name: 'options', argumentIndex: 2, source: 'package-call-argument' }]) : [{ name: 'key', argumentIndex: 2, source: 'package-call-argument' }, ...(optionsInput ? [{ name: 'options', argumentIndex: 3, source: 'package-call-argument' }] : put && !upload ? [{ name: 'text', argumentIndex: 3, source: 'package-call-argument' }] : [])],
        providerRequirements: [op.kind, 'secret.get', 'time.wall-clock'], schemaReferences: [],
        redaction: optionsInput ? ['key', 'options', 'authorization', 'hex', 'etag'] : list ? ['options', 'entries', 'nextContinuationToken'] : ['key', 'text', 'sha256', 'etag', 'contentType'], loc: sourceLoc(source, node)
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  const cryptoRequirements = effects.length ? [{ version: PACKAGE_CRYPTO_REQUIREMENT_VERSION, algorithms: S3_CRYPTO_ALGORITHMS, reachable: true, requestedBy: S3_PACKAGE, semanticOwner: '@pulse-compute/crypto' }] : [];
  return {
    artifact: { version: S3_LOWERING_PLAN_VERSION, contractId: S3_CONTRACT_ID, package: S3_PACKAGE, lowerableSubpath: S3_PACKAGE,
      status: diagnostics.length ? 'error' : 'ok', canonicalEffects: effects, cryptoRequirements },
    canonicalEffects: effects, cryptoRequirements, diagnostics, hasErrors: diagnostics.length > 0
  };
}
module.exports = { buildS3LoweringPlan };
