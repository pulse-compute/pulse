'use strict';
const { normalizeDiagnostic, sourceLoc } = require('@pulse-compute/wasm-contracts/diagnostics');
const { CANONICAL_PACKAGE_EFFECT_VERSION } = require('@pulse-compute/wasm-contracts/handler/canonical-runtime');
const { PACKAGE_CRYPTO_REQUIREMENT_VERSION } = require('@pulse-compute/wasm-contracts/package/package-contract');
const { normalizeMacTextOptions } = require('./src/provider.cjs');
const operations = ['digestText', 'verifyMacText', 'signMacText', 'randomHandle'];
const PACKAGE = '@pulse-compute/crypto';
function buildCryptoLoweringPlan(input = {}) {
  const ts = input.typescript || require('typescript');
  const source = input.sourceFile || ts.createSourceFile(input.sourcePath || 'index.ts', input.sourceText || '', ts.ScriptTarget.ES2022, true);
  const namespaces = new Set(), direct = new Map(), diagnostics = [], effects = [];
  const error = (node, suffix, message) => diagnostics.push(normalizeDiagnostic({
    phase: 'crypto-lowering', severity: 'error', code: `PULSEWASM_CRYPTO_DIGEST_${suffix}`, message,
    hint: 'Await the imported Crypto operation directly into a local variable. Only digestText also supports keyed ctx.parallel.', loc: sourceLoc(source, node)
  }));
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== PACKAGE || statement.importClause?.isTypeOnly) continue;
    if (statement.importClause?.name) namespaces.add(statement.importClause.name.text);
    const named = statement.importClause?.namedBindings;
    if (named && ts.isNamedImports(named)) for (const entry of named.elements) {
      if (entry.isTypeOnly) continue;
      const name = (entry.propertyName || entry.name).text;
      if (name === 'crypto') namespaces.add(entry.name.text);
      if (operations.includes(name)) direct.set(entry.name.text, name);
    }
  }
  function checkBinding(name) {
    if (ts.isIdentifier(name)) {
      if (namespaces.has(name.text) || direct.has(name.text)) error(name, 'SHADOWED', 'Imported Crypto bindings cannot be shadowed.');
    } else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
      for (const element of name.elements) if (ts.isBindingElement(element)) checkBinding(element.name);
    }
  }
  function operation(expression) {
    if (ts.isIdentifier(expression)) return direct.get(expression.text);
    if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)
      && namespaces.has(expression.expression.text) && operations.includes(expression.name.text)) return expression.name.text;
    return null;
  }
  const isContextOperation = expression => !!operation(expression);
  function staticObject(node, depth = 0) {
    if (depth > 1 || !node || !ts.isObjectLiteralExpression(node)) return null;
    const result = Object.create(null);
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) return null;
      const name = property.name.text;
      if (Object.hasOwn(result, name)) return null;
      const value = property.initializer;
      result[name] = ts.isStringLiteral(value) ? value.text : staticObject(value, depth + 1);
    }
    return result;
  }
  const macError = (node, suffix, message) => diagnostics.push(normalizeDiagnostic({
    phase: 'crypto-lowering', severity: 'error', code: `PULSEWASM_CRYPTO_MAC_TEXT_${suffix}`, message,
    hint: 'Await crypto.signMacText(ctx, message, options) or crypto.verifyMacText(ctx, message, tag, options) with a literal HS256 secret binding.', loc: sourceLoc(source, node)
  }));
  // Raw-byte verification remains ordinary JavaScript. Only the request-owned
  // operations acquire these import-identity restrictions.
  let hasContextUse = false;
  function findContextUse(node) {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (isContextOperation(node)
      || ts.isPropertyAccessExpression(node) && operations.includes(node.name.text)
      || ts.isElementAccessExpression(node) && node.argumentExpression && ts.isStringLiteralLike(node.argumentExpression) && operations.includes(node.argumentExpression.text)) hasContextUse = true;
    ts.forEachChild(node, findContextUse);
  }
  findContextUse(source);
  function visit(node) {
    if (ts.isTypeNode(node)) return;
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) checkBinding(node.name);
    if (ts.isIdentifier(node) && namespaces.has(node.text)
      && !ts.isImportClause(node.parent) && !ts.isImportSpecifier(node.parent)
      && !(ts.isPropertyAccessExpression(node.parent))) error(node, 'DETACHED', 'The Crypto facade cannot be detached or accessed dynamically.');
    if (isContextOperation(node) && !ts.isImportSpecifier(node.parent)
      && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
      && (!ts.isCallExpression(node.parent) || node.parent.expression !== node)) error(node, 'DETACHED', 'Request-owned Crypto operations cannot be detached or aliased.');
    if (ts.isCallExpression(node) && isContextOperation(node.expression)) {
      const op = operation(node.expression);
      const signing = op === 'signMacText';
      const isMac = signing || op === 'verifyMacText';
      const random = op === 'randomHandle';
      const report = isMac ? macError : error;
      let fn = node.parent;
      while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
      const supportedFunction = fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn));
      const ctx = supportedFunction && fn.parameters[0] && fn.parameters[0].name;
      const arity = { randomHandle: 1, digestText: 2, signMacText: 3, verifyMacText: 4 };
      if (node.questionDotToken || node.expression.questionDotToken || node.arguments.some(ts.isSpreadElement)
        || node.arguments.length !== arity[op] || !ctx || !ts.isIdentifier(ctx)
        || !ts.isIdentifier(node.arguments[0]) || node.arguments[0].text !== ctx.text) {
        report(node, 'ARGUMENTS', 'Use the current handler context and the exact arguments for crypto.' + op + '().'); return;
      }
      let placement = '';
      const parent = node.parent;
      if (ts.isAwaitExpression(parent) && ts.isVariableDeclaration(parent.parent)) placement = 'variable';
      if (!isMac && !random && ts.isPropertyAssignment(parent) && ts.isObjectLiteralExpression(parent.parent)) {
        const call = parent.parent.parent;
        if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)
          && ts.isIdentifier(call.expression.expression) && call.expression.expression.text === ctx.text
          && call.expression.name.text === 'parallel' && ts.isAwaitExpression(call.parent)) placement = 'statement';
      }
      if (!placement) { report(node, 'PLACEMENT', 'Await crypto.' + op + ' directly into a local.'); return; }
      if (random) {
        effects.push({ version: CANONICAL_PACKAGE_EFFECT_VERSION, contractId: 'pulse.crypto', package: PACKAGE, import: PACKAGE,
          kind: 'crypto.randomHandle', capability: 'crypto.randomHandle', result: 'random-handle', providerKind: 'crypto', operation: op, placement,
          range: { start: node.getStart(source), end: node.getEnd() }, resource: {}, payload: {}, runtimeInputs: [],
          providerRequirements: ['crypto.randomHandle'], schemaReferences: [], redaction: ['value'], loc: sourceLoc(source, node) });
        return;
      }
      if (isMac) {
        const options = normalizeMacTextOptions(staticObject(node.arguments[signing ? 2 : 3]));
        if (!options) { macError(node, 'OPTIONS', 'MAC operations require exact static HS256 options and a bounded named secret descriptor.'); return; }
        effects.push({ version: CANONICAL_PACKAGE_EFFECT_VERSION, contractId: 'pulse.crypto', package: PACKAGE, import: PACKAGE,
          kind: 'crypto.' + op, capability: 'crypto.' + op, result: signing ? 'mac-text-signature' : 'mac-text-verification',
          providerKind: 'crypto', operation: op, placement,
          range: { start: node.getStart(source), end: node.getEnd() }, resource: { keyType: 'secret', secretBinding: options.key.binding }, payload: options,
          runtimeInputs: [{ name: 'message', argumentIndex: 1, source: 'package-call-argument' },
            ...(signing ? [] : [{ name: 'tag', argumentIndex: 2, source: 'package-call-argument' }])],
          providerRequirements: ['crypto.' + op, 'secret.get'], schemaReferences: [], redaction: ['message', 'tag', 'key'], loc: sourceLoc(source, node) });
        return;
      }
      effects.push({ version: CANONICAL_PACKAGE_EFFECT_VERSION, contractId: 'pulse.crypto', package: PACKAGE, import: PACKAGE,
        kind: 'crypto.digestText', capability: 'crypto.digestText', result: 'text-digest-result', providerKind: 'crypto', operation: 'digestText', placement,
        range: { start: node.getStart(source), end: node.getEnd() }, resource: {}, payload: {},
        runtimeInputs: [{ name: 'text', argumentIndex: 1, source: 'package-call-argument' }],
        providerRequirements: ['crypto.digestText'], schemaReferences: [], redaction: ['text', 'sha256'], loc: sourceLoc(source, node) });
    }
    ts.forEachChild(node, visit);
  }
  if (hasContextUse) visit(source);
  const algorithms = [...new Set(effects.filter(effect => effect.operation !== 'randomHandle').map(effect =>
    effect.operation === 'signMacText' ? 'HMAC-SHA256' : effect.operation === 'verifyMacText' ? 'HS256' : 'SHA-256'))].sort();
  const cryptoRequirements = algorithms.length ? [{ version: PACKAGE_CRYPTO_REQUIREMENT_VERSION, algorithms, reachable: true, requestedBy: PACKAGE, semanticOwner: PACKAGE }] : [];
  return { artifact: { version: 'pulse.crypto-text-lowering-plan.v1', contractId: 'pulse.crypto', package: PACKAGE, lowerableSubpath: PACKAGE,
    status: diagnostics.length ? 'error' : 'ok', canonicalEffects: effects, cryptoRequirements },
    canonicalEffects: effects, cryptoRequirements, diagnostics, hasErrors: diagnostics.length > 0 };
}
module.exports = { buildCryptoLoweringPlan };
