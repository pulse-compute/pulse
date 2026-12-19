'use strict';

const { hostExtensions } = require('@pulse-compute/wasm-contracts/provider/toolchain');
const { npmPackage, contractId } = require('./pulse.package.json');
const definitions = require('./definitions.cjs');

function contribution(operation) {
  const fs = require('node:fs');
  const file = require('node:path').join(__dirname, 'runtime', operation + '.as.ts');
  const runtime = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  const base = definitions[operation];
  const definition = runtime && operation === 'lookup' ? { ...base, imports: [...base.imports,
    { module: 'fastly_cache', name: 'get_length', parameters: ['i32','i32'], results: ['i32'] }] } : base;
  return { id: npmPackage + ':' + operation, version: hostExtensions.VERSION, kind: 'host-extension',
    mediaType: 'text/assemblyscript', package: npmPackage, contractId,
    data: hostExtensions.returning.binding(definition, '__fixture_' + operation, runtime) };
}
function build({ typescript: ts, sourceFile: source }) {
  const effects = [], diagnostics = [], used = new Set(), bindings = new Map();
  const checker = ts.createProgram([source.fileName], { noLib: true, noResolve: true }, {
    ...ts.createCompilerHost({}), getSourceFile: file => file === source.fileName ? source : undefined
  }).getTypeChecker();
  const symbol = node => node && checker.getSymbolAtLocation(node);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== npmPackage) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
    for (const spec of clause.namedBindings.elements) {
      const name = (spec.propertyName || spec.name).text;
      if (!spec.isTypeOnly && Object.hasOwn(definitions,name) && symbol(spec.name)) bindings.set(symbol(spec.name),name);
    }
  }
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const operation = bindings.get(symbol(node.expression));
      if (operation) {
        const { id, inputs } = definitions[operation];
        const start = node.getStart(source);
        const pos = source.getLineAndCharacterOfPosition(start);
        const loc = { file: source.fileName, start: { line: pos.line + 1, column: pos.character + 1, offset: start } };
        const local = node.parent.parent;
        let owner = node.parent;
        while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
        const context = owner?.parameters[0]?.name;
        const valid = ts.isAwaitExpression(node.parent) && ts.isVariableDeclaration(local)
          && ts.isIdentifier(local.name) && local.initializer === node.parent && !node.questionDotToken
          && node.arguments.length === inputs.length + 1 && !node.arguments.some(ts.isSpreadElement)
          && context && ts.isIdentifier(context) && ts.isIdentifier(node.arguments[0])
          && symbol(context) && symbol(context) === symbol(node.arguments[0]);
        if (!valid) diagnostics.push({ code: 'PULSE_HOST_EXTENSION_PLACEMENT', severity: 'error', loc,
          message: 'Bind the awaited operation to a local with the current handler context.' });
        else {
          used.add(operation);
          effects.push({ version: 'pulse.canonical-package-effect.v1', package: npmPackage, contractId,
            import: npmPackage, kind: 'host.extension', providerKind: 'host-extension', operation,
            capability: 'host.extension', providerRequirements: ['host.extension'], result: 'object', placement: 'variable',
            loc, range: { start, end: node.getEnd() }, resource: { kind: 'literal', value: id }, payload: {},
            runtimeInputs: inputs.map(({name}, i) => ({ name, argumentIndex: i+1, source: 'package-call-argument' })) });
        }
      }
    }
    ts.forEachChild(node,visit);
  }
  visit(source);
  const hasErrors = diagnostics.length > 0;
  return { artifact: { version: 'outside.cache.v1', status: hasErrors ? 'error' : 'ok', contractId, package: npmPackage },
    canonicalEffects: effects, realizationArtifacts: [...used].map(contribution), diagnostics, hasErrors };
}
module.exports = { build, contribution };
