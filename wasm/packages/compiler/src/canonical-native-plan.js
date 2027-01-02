'use strict';

const crypto = require('node:crypto');
const { terminalPackageNativeForCompiled } = require('./spine/terminal-package-native.js');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { executeCanonicalNativePlanSpine } = require('./spine/canonical-native-plan.js');
const { inspectBoundedPureLoop, inspectBoundedReadLoop } = require('./spine/bounded-pure-loop.js');
const resultFacts = require('./native-result-facts.js');

function containsYield(node) {
  if (ts.isYieldExpression(node)) return true;
  return Boolean(ts.forEachChild(node, child => containsYield(child) || undefined));
}

const contract = require('@pulse-compute/wasm-contracts/handler/canonical-native-plan');
const loggingContract = require('@pulse-compute/wasm-contracts/logging');
const cryptoContract = require('@pulse-compute/wasm-contracts/crypto/contracts');
const eventContract = require('@pulse-compute/wasm-contracts/events');
const pureValues = require('./pure-helper-values');
const CANONICAL_NATIVE_PLAN_COMPILER_VERSION = 'pulse.canonical-native-plan-compiler.v11';
const { lowerSharedStages, validateSharedStages } = require('./shared-stage-plan');
const GENERATED_HANDLER_NAME = '__pulse_handler';
const PULSE_RUNTIME_PARAMETER = '__pulse';

const ASSIGNMENT_OPERATORS = new Set([
  '=', '+=', '-=', '*=', '/=', '%=', '**=', '&&=', '||=', '??=', '&=', '|=', '^=', '<<=', '>>=', '>>>='
]);
const PURE_BINARY_OPERATORS = new Set([
  '===', '!==', '==', '!=', '<', '<=', '>', '>=', '+', '-', '*', '/', '%', '**',
  '&&', '||', '??', '&', '|', '^', '<<', '>>', '>>>', 'in'
]);
const PREFIX_OPERATORS = new Set(['!', '+', '-', '~', 'typeof', 'void']);
const UPDATE_OPERATORS = new Set(['++', '--']);
const FETCH_RESPONSE_METHODS = new Set(['json', 'text', 'header']);
const COMPILER_OWNED_INTRINSICS = Object.freeze({
  __pulse_event_runtime_id: Object.freeze(['event.runtime-id', 'number']),
  __pulse_router_match: Object.freeze(['router.match', 'boolean']),
  __pulse_router_param: Object.freeze(['router.param', 'string-or-undefined'])
});
const EFFECT_STATIC_FIELDS = new Set([
  'id', 'kind', 'source', 'package', 'contractId', 'providerKind', 'operation', 'capability', 'result'
]);

class CanonicalNativePlanError extends Error {
  constructor(message, diagnostics = []) {
    super(message);
    this.name = 'CanonicalNativePlanError';
    this.code = 'PULSE_CANONICAL_NATIVE_PLAN_FAILED';
    this.diagnostics = Object.freeze([...diagnostics]);
  }
}

function stableHash(value) {
  return crypto.createHash(contract.CANONICAL_NATIVE_PLAN_HASH_ALGORITHM).update(String(value)).digest('hex');
}

function stableObject(value) {
  if (Array.isArray(value)) return value.map(stableObject);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) out[key] = stableObject(value[key]);
  }
  return out;
}

function stableStringify(value, space = 0) {
  return JSON.stringify(stableObject(value), null, space);
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const item of Object.values(value)) deepFreeze(item);
  return Object.freeze(value);
}

function sourcePosition(sourceFile, node) {
  const offset = node && typeof node.getStart === 'function' ? node.getStart(sourceFile) : 0;
  const position = sourceFile.getLineAndCharacterOfPosition(offset);
  return Object.freeze({ line: position.line + 1, column: position.character + 1, offset });
}

function diagnostic(sourceFile, node, code, message, detail = {}) {
  return Object.freeze({
    code,
    kind: 'CanonicalNativePlanDiagnostic',
    severity: 'error',
    message,
    file: sourceFile ? sourceFile.fileName : undefined,
    position: sourceFile ? sourcePosition(sourceFile, node || sourceFile) : undefined,
    detail: Object.freeze({ ...detail })
  });
}

function unwrap(node) {
  let current = node;
  while (current && (
    ts.isParenthesizedExpression(current)
    || ts.isAsExpression(current)
    || ts.isNonNullExpression(current)
    || ts.isTypeAssertionExpression(current)
    || ts.isPartiallyEmittedExpression(current)
  )) current = current.expression;
  return current;
}

function literalString(node) {
  const current = unwrap(node);
  return current && (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) ? current.text : undefined;
}

function propertyName(sourceFile, name) {
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return String(name.text);
  if (ts.isComputedPropertyName(name)) return undefined;
  return name ? name.getText(sourceFile) : undefined;
}

function declarationKind(statement) {
  const flags = statement.declarationList.flags;
  if ((flags & ts.NodeFlags.Const) !== 0) return 'const';
  if ((flags & ts.NodeFlags.Let) !== 0) return 'let';
  return 'var';
}

function formatStatementPath(parts) {
  let out = String(parts[0] || 'entry');
  for (const part of parts.slice(1)) {
    if (typeof part === 'number') out += `[${part}]`;
    else out += `.${part}`;
  }
  return out;
}

function generatedHandler(sourceFile) {
  return sourceFile.statements.filter((statement) => (
    ts.isFunctionDeclaration(statement)
    && statement.name
    && statement.name.text === GENERATED_HANDLER_NAME
  ));
}

function contextPath(node, ctxName) {
  const parts = [];
  let current = unwrap(node);
  while (current && ts.isPropertyAccessExpression(current)) {
    parts.unshift(current.name.text);
    current = unwrap(current.expression);
  }
  if (current && ts.isIdentifier(current) && current.text === ctxName) return parts;
  return undefined;
}

function contextValueKind(parts) {
  const key = parts.join('.');
  if (['req.method', 'req.url', 'req.path'].includes(key)) return 'string';
  const metadata = contract.fastlyMetadataCapability(key);
  if (metadata) return metadata === 'fastly.device' ? 'boolean-or-undefined' : 'string-or-undefined';
  if (key === 'req.headers') return 'headers';
  if (key === 'event.payload') return 'json';
  return 'unknown';
}

function intrinsicForContextCall(parts) {
  const key = parts.join('.');
  const entries = {
    'req.header': ['request.header', 'string-or-undefined'],
    'req.text': ['request.text', 'string'],
    'req.body': ['request.body.forward-marker', 'incoming-body-marker'],
    'output.close': ['response.output.close', 'pulse-result'],
    'req.json': ['request.json', 'json'],
    json: ['response.json', 'pulse-result'],
    encodeJson: ['schema.encode.text', 'string'],
    decodeJson: ['schema.decode.text', 'json'],
    text: ['response.text', 'pulse-result'],
    response: ['response.custom', 'pulse-result'],
    kv: ['kv.namespace', 'kv-namespace'],
    'state.get': ['state.get', 'string-or-undefined'],
    'state.set': ['state.set', 'undefined']
  };
  return entries[key];
}

function resultKindForEffect(site, decoder, continuation, resultMode) {
  if (site.fetchErrors === 'collect' || site.fetchTiming) return 'fetch-outcome-' + (site.decoder || 'response');
  if (site.decoder === 'jsonWithStatus' || (decoder && decoder.kind === 'json')) return 'json';
  if (decoder && decoder.kind === 'text') return 'string';
  if (resultMode === 'return' && continuation && continuation.kind === 'opaque-fetch-return') return 'opaque-response';
  if (site.result === 'opaque-response') return 'opaque-response';
  if (site.result === 'structured-response') return 'structured-response';
  if (site.result === 'ack') return 'ack';
  if (site.result === 'string') return 'string';
  if (site.kind === 'fetch') return 'fetch-response';
  if (site.kind === 'config.get' || site.kind === 'secret.get') return 'string-or-undefined';
  if (site.kind === 'output.readTextChunk') return 'json';
  if (site.kind === 'time.now') return 'json';
  if (site.kind === 'kv.get') return 'json-or-undefined';
  if (site.kind === 'kv.put') return 'ack';
  if (['kv.getBytes', 'kv.getVersioned', 'kv.insertIfAbsent', 'kv.insertIfAbsentExpiring', 'kv.putExpiring', 'kv.compareAndSwap', 'kv.list', 'kv.delete'].includes(site.kind)) return 'json';
  if (site.kind === 'event.emit') return 'ack';
  return 'unknown';
}

class NativePlanBuilder {
  constructor(compiled, options = {}) {
    this.compiled = compiled;
    this.options = options;
    this.diagnostics = [];
    this.effects = [];
    this.locals = [];
    this.handlers = [];
    this.helpers = [];
    this.handlerLocalIndex = 0;
    this.effectOccurrences = new Map();
    this.continuationOccurrences = new Map();
    this.localIndex = 0;
    this.effectOrder = 0;
    this.reporting = loggingContract.reportingDescriptor(options.reporting);
    this.metadataReads = new Set();
    this.enabledLogCount = 0;
    this.prunedLogCount = 0;
    this.summary = {
      statementCount: 0,
      expressionCount: 0,
      localCount: 0,
      branchCount: 0,
      returnCount: 0,
      effectCount: 0,
      effectGroupCount: 0,
      continuationCount: 0,
      maxStatementDepth: 0
    };

    if (!compiled || compiled.ok !== true || !compiled.metadata || typeof compiled.generatedSource !== 'string') {
      const code = contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.COMPILED_PROGRAM_REQUIRED;
      throw new CanonicalNativePlanError('A successful canonical compilation is required to build a native plan.', [
        diagnostic(undefined, undefined, code, 'Expected compileCanonicalSource/compileCanonicalProject output with metadata and generatedSource.')
      ]);
    }

    if (compiled.nativeEligibility && compiled.nativeEligibility.eligible !== true) {
      const diagnostics = (compiled.nativeEligibility.blockers || []).map((blocker) => Object.freeze({
        code: blocker.code,
        kind: 'CanonicalNativePlanDiagnostic',
        severity: 'error',
        message: blocker.message,
        file: blocker.source && blocker.source.file,
        position: blocker.source ? Object.freeze({ line: blocker.source.line, column: blocker.source.column }) : undefined,
        detail: Object.freeze({
          blockerId: blocker.id,
          blockerKind: blocker.kind,
          moduleId: blocker.moduleId,
          handlerIds: blocker.handlerIds,
          packageName: blocker.packageName,
          packageSubpath: blocker.packageSubpath,
          contractId: blocker.contractId,
          specifier: blocker.specifier,
          automaticFallback: false
        })
      }));
      throw new CanonicalNativePlanError(
        `The canonical project is not eligible for native-plan lowering (${diagnostics.length} blocker${diagnostics.length === 1 ? '' : 's'}).`,
        diagnostics
      );
    }

    const eventCatalog = compiled.eventCatalog || compiled.metadata && compiled.metadata.events && compiled.metadata.events.catalog;
    const nativeIneligibleEvents = eventCatalog && Array.isArray(eventCatalog.events)
      ? eventCatalog.events.filter((entry) => entry && entry.eligibility && entry.eligibility.native !== true)
      : [];
    if (nativeIneligibleEvents.length > 0) {
      throw new CanonicalNativePlanError(
        `The canonical event catalog contains ${nativeIneligibleEvents.length} event handler${nativeIneligibleEvents.length === 1 ? '' : 's'} not eligible for Native lowering.`,
        nativeIneligibleEvents.map((entry) => diagnostic(
          undefined,
          undefined,
          contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EVENT_HANDLER_INELIGIBLE,
          `Event ${JSON.stringify(entry.type)} is not eligible for Native lowering in this implementation pass.`,
          {
            eventStableId: entry.stableId,
            eventRuntimeId: entry.runtimeId,
            handlerStableId: entry.handlerStableId,
            capabilities: entry.capabilities,
            automaticFallback: false
          }
        ))
      );
    }

    this.metadata = compiled.metadata;
    this.callableSource = compiled.callableSource;
    this.loweredCallableSites = new Set();
    this.callableSites = 0;
    this.resources = options.binaryResources || compiled.binaryResources;
    if (this.resources) require('@pulse-compute/wasm-contracts/resources/embedded').validateResourceCatalogue(this.resources);
    this.usedResources = new Set();
    this.numericWorkspaces = [];
    this.pureTypes = new Map();
    this.pureTypes.schemas = compiled.metadata.schemaRegistry;
    this.helperBodies = new Map((this.metadata.sourceHelpers || this.metadata.router?.helpers || []).map(helper => [helper.name, helper]));
    if (this.metadata.capabilities?.some(id => ['request.body.forward', 'request.body.transform', 's3.putBody'].includes(id))
      && this.metadata.capabilities.some(id => ['request.text', 'request.json'].includes(id))) {
      throw new CanonicalNativePlanError('Native incoming forwarding/transforms cannot be combined with structured request reads.', [
        diagnostic(undefined, undefined, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED,
          'Native forwarding/transform applications cannot also project structured request bodies.', { automaticFallback: false })
      ]);
    }
    if (this.metadata.capabilities?.includes('s3.putBody') && this.metadata.capabilities.some(id =>
      ['request.body.forward', 'request.body.transform'].includes(id))) {
      throw new CanonicalNativePlanError('A Native S3 upload cannot share input ownership with another body transport.', []);
    }
    this.packageApplication = terminalPackageNativeForCompiled(compiled);
    this.routerBodies = new Map((this.metadata.router?.entries || [])
      .filter(entry => entry.nativeBody).map(entry => [entry.nativeBody.name, entry]));
    this.bodyNodes = new Map();
    this.generatedFile = `${this.metadata.file || 'app.ts'}.canonical.generated.js`;
    this.sourceFile = ts.createSourceFile(
      this.generatedFile,
      compiled.generatedSource,
      ts.ScriptTarget.ES2022,
      true,
      ts.ScriptKind.JS
    );
    const handlers = generatedHandler(this.sourceFile);
    if (handlers.length === 0) {
      this.fail(this.sourceFile, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.GENERATED_HANDLER_MISSING, `Generated canonical program does not contain ${GENERATED_HANDLER_NAME}.`);
      this.handler = undefined;
    } else {
      if (handlers.length > 1) this.fail(handlers[1], contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.GENERATED_HANDLER_DUPLICATE, `Generated canonical program contains more than one ${GENERATED_HANDLER_NAME}.`);
      this.handler = handlers[0];
    }
    this.ctxName = this.handler && this.handler.parameters[0] && ts.isIdentifier(this.handler.parameters[0].name)
      ? this.handler.parameters[0].name.text
      : String(this.metadata.ctxParameter || 'ctx');
    const collectBodies = node => {
      if (ts.isFunctionDeclaration(node) && (this.routerBodies.has(node.name?.text) || this.helperBodies.has(node.name?.text))) {
        if (this.bodyNodes.has(node.name.text)) this.fail(node, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.PLAN_INVALID, 'Duplicate private Router body.');
        this.bodyNodes.set(node.name.text, node);
      }
      ts.forEachChild(node, collectBodies);
    };
    if (this.handler) collectBodies(this.handler);
    this.effectSites = new Map((this.metadata.effectSites || []).map((site) => [String(site.id), site]));
    this.continuationSites = new Map((this.metadata.continuationSites || []).map((site) => [String(site.id), site]));
    this.compilerOwnedCalls = new Set((this.metadata.compilerOwnedCalls || []).map(String));
    this.compilerOwnedIntrinsics = new Map(Object.entries(COMPILER_OWNED_INTRINSICS));
    for (const entry of this.metadata.compilerOwnedIntrinsics || []) {
      if (!entry || !entry.compilerName || !entry.intrinsic) continue;
      this.compilerOwnedIntrinsics.set(String(entry.compilerName), Object.freeze([
        String(entry.intrinsic),
        String(entry.valueKind || 'unknown')
      ]));
    }
  }

  fail(node, code, message, detail = {}) {
    this.diagnostics.push(diagnostic(this.sourceFile, node, code, message, detail));
  }

  expression(node, scope) {
    const current = unwrap(node);
    this.summary.expressionCount += 1;
    if (!current) return Object.freeze({ kind: 'undefined', valueKind: 'undefined' });

    if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) {
      return Object.freeze({ kind: 'literal', value: current.text, valueKind: 'string' });
    }
    if (ts.isNumericLiteral(current)) {
      return Object.freeze({ kind: 'literal', value: Number(current.text), valueKind: 'number' });
    }
    if (current.kind === ts.SyntaxKind.TrueKeyword || current.kind === ts.SyntaxKind.FalseKeyword) {
      return Object.freeze({ kind: 'literal', value: current.kind === ts.SyntaxKind.TrueKeyword, valueKind: 'boolean' });
    }
    if (current.kind === ts.SyntaxKind.NullKeyword) return Object.freeze({ kind: 'literal', value: null, valueKind: 'null' });

    const workspace = node => ts.isIdentifier(node) && scope.get(node.text)?.workspaceId;
    if (ts.isPropertyAccessExpression(current) && workspace(current.expression)) {
      if (current.name.text !== 'length') this.fail(current, 'PULSE_NUMERIC_WORKSPACE_INVALID', 'Workspace property is unsupported.');
      return Object.freeze({ kind: 'workspace-read', version: 'pulse.numeric-workspace.v1', workspaceId: workspace(current.expression), valueKind: 'number' });
    }
    if (ts.isElementAccessExpression(current) && workspace(current.expression)) return Object.freeze({
      kind: 'workspace-read', version: 'pulse.numeric-workspace.v1', workspaceId: workspace(current.expression), offset: this.expression(current.argumentExpression, scope), valueKind: 'number'
    });
    if (ts.isBinaryExpression(current) && ts.isElementAccessExpression(current.left) && workspace(current.left.expression)
      && current.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && current.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      if (current.operatorToken.kind !== ts.SyntaxKind.EqualsToken) this.fail(current, 'PULSE_NUMERIC_WORKSPACE_INVALID', 'Workspace writes require simple assignment.');
      return Object.freeze({ kind: 'workspace-write', version: 'pulse.numeric-workspace.v1', workspaceId: workspace(current.left.expression),
        offset: this.expression(current.left.argumentExpression, scope), value: this.expression(current.right, scope), valueKind: 'number' });
    }
    if (ts.isIdentifier(current)) {
      if (current.text === 'undefined') return Object.freeze({ kind: 'undefined', valueKind: 'undefined' });
      if (current.text === this.ctxName) return Object.freeze({ kind: 'context-read', path: Object.freeze([]), valueKind: 'unknown' });
      if (scope.get(current.text)?.workspaceId) this.fail(current, 'PULSE_NUMERIC_WORKSPACE_INVALID', 'Workspace cannot escape.');
      const local = scope.get(current.text);
      if (!local) {
        this.fail(current, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.LOCAL_UNRESOLVED, `Generated canonical expression references unresolved local ${current.text}.`, { local: current.text });
        return Object.freeze({ kind: 'local', id: `unresolved:${current.text}`, name: current.text, valueKind: 'unknown' });
      }
      if (local.resourceId) this.fail(current, 'PULSE_BINARY_RESOURCE_INVALID', 'Resource views cannot escape their direct scalar reads.');
      return Object.freeze({ kind: 'local', id: local.id, name: local.name, valueKind: local.valueKind });
    }

    if (ts.isArrayLiteralExpression(current)) {
      const items = current.elements.map((item) => {
        if (ts.isSpreadElement(item)) return Object.freeze({ kind: 'spread', value: this.expression(item.expression, scope), valueKind: 'unknown' });
        if (ts.isOmittedExpression(item)) return Object.freeze({ kind: 'undefined', valueKind: 'undefined' });
        return this.expression(item, scope);
      });
      return Object.freeze({ kind: 'array', items: Object.freeze(items), valueKind: 'array' });
    }

    if (ts.isObjectLiteralExpression(current)) {
      const entries = [];
      for (const property of current.properties) {
        if (ts.isSpreadAssignment(property)) {
          entries.push(Object.freeze({ kind: 'spread', value: this.expression(property.expression, scope) }));
          continue;
        }
        if (ts.isShorthandPropertyAssignment(property)) {
          const local = scope.get(property.name.text);
          if (!local) {
            this.fail(property, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.LOCAL_UNRESOLVED, `Object shorthand references unresolved local ${property.name.text}.`, { local: property.name.text });
            continue;
          }
          if (local.resourceId) this.fail(property, 'PULSE_BINARY_RESOURCE_INVALID', 'Resource views cannot be stored in objects.');
          entries.push(Object.freeze({
            kind: 'property',
            key: Object.freeze({ kind: 'literal', value: property.name.text }),
            value: Object.freeze({ kind: 'local', id: local.id, name: local.name, valueKind: local.valueKind })
          }));
          continue;
        }
        if (ts.isPropertyAssignment(property)) {
          const computed = ts.isComputedPropertyName(property.name);
          const key = computed
            ? Object.freeze({ kind: 'computed', value: this.expression(property.name.expression, scope) })
            : Object.freeze({ kind: 'literal', value: propertyName(this.sourceFile, property.name) });
          entries.push(Object.freeze({ kind: 'property', key, value: this.expression(property.initializer, scope) }));
          continue;
        }
        this.fail(property, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, 'Object methods and accessors are outside the canonical native value model.', { syntax: ts.SyntaxKind[property.kind] });
      }
      return Object.freeze({ kind: 'object', entries: Object.freeze(entries), valueKind: 'object' });
    }

    if (ts.isTemplateExpression(current)) {
      const parts = [Object.freeze({ kind: 'text', value: current.head.text })];
      for (const span of current.templateSpans) {
        parts.push(Object.freeze({ kind: 'value', value: this.expression(span.expression, scope) }));
        parts.push(Object.freeze({ kind: 'text', value: span.literal.text }));
      }
      return Object.freeze({ kind: 'template', parts: Object.freeze(parts), valueKind: 'string' });
    }

    if (ts.isBinaryExpression(current)) {
      const operator = current.operatorToken.getText(this.sourceFile);
      if (ASSIGNMENT_OPERATORS.has(operator)) {
        const target = this.assignmentTarget(current.left, scope);
        const value = this.expression(current.right, scope);
        if (operator === '=' && target.kind === 'local') {
          const type = pureValues.readType(value, this.pureTypes, this.activeHelper?.pure === true);
          if (type) this.pureTypes.set(target.id, type);
          else this.pureTypes.delete(target.id);
        }
        return Object.freeze({ kind: 'assignment', operator, target, value, valueKind: value.valueKind || 'unknown' });
      }
      if (!PURE_BINARY_OPERATORS.has(operator)) {
        this.fail(current.operatorToken, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, `Binary operator ${operator} is outside the canonical native value model.`, { operator });
      }
      const left = this.expression(current.left, scope);
      const right = this.expression(current.right, scope);
      return Object.freeze({ kind: 'binary', operator, left, right, valueKind: pureValues.binaryKind(operator, left.valueKind, right.valueKind) });
    }

    if (ts.isPrefixUnaryExpression(current)) {
      const operator = ts.tokenToString(current.operator) || current.getText(this.sourceFile).slice(0, 1);
      if (UPDATE_OPERATORS.has(operator)) {
        return Object.freeze({ kind: 'update', operator, prefix: true, target: this.assignmentTarget(current.operand, scope), valueKind: 'number' });
      }
      if (!PREFIX_OPERATORS.has(operator)) {
        this.fail(current, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, `Prefix operator ${operator} is outside the canonical native value model.`, { operator });
      }
      const value = this.expression(current.operand, scope);
      return Object.freeze({ kind: 'unary', operator, value, valueKind: pureValues.unaryKind(operator) });
    }

    if (ts.isPostfixUnaryExpression(current)) {
      const operator = ts.tokenToString(current.operator) || current.getText(this.sourceFile).slice(-2);
      if (!UPDATE_OPERATORS.has(operator)) this.fail(current, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, `Postfix operator ${operator} is outside the canonical native value model.`, { operator });
      return Object.freeze({ kind: 'update', operator, prefix: false, target: this.assignmentTarget(current.operand, scope), valueKind: 'number' });
    }

    if (ts.isConditionalExpression(current)) {
      const whenTrue = this.expression(current.whenTrue, scope);
      const whenFalse = this.expression(current.whenFalse, scope);
      return Object.freeze({
        kind: 'conditional',
        test: this.expression(current.condition, scope),
        whenTrue,
        whenFalse,
        valueKind: whenTrue.valueKind === whenFalse.valueKind ? whenTrue.valueKind : 'unknown'
      });
    }

    if (ts.isPropertyAccessExpression(current)) {
      const ctxPath = contextPath(current, this.ctxName);
      const key = ctxPath?.join('.');
      const capability = ctxPath && contract.fastlyMetadataCapability(key);
      // A guard on the optional Fastly namespace still selects a fixed provider slot.
      // For geo and device the guard sits on the inner access, not the leaf.
      if (current.questionDotToken && !(capability && ctxPath.length === 2)) {
        this.fail(current, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, 'Optional property access is outside the canonical native value model.');
      }
      const eventPayloadMember = ctxPath
        && ctxPath.length > 2
        && ctxPath[0] === 'event'
        && ctxPath[1] === 'payload';
      if (ctxPath && !eventPayloadMember) {
        if (!contract.CANONICAL_NATIVE_CONTEXT_READS.includes(key)) {
          this.fail(current, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, `Context read ctx.${key} is not part of the canonical native context contract.`, { path: ctxPath });
        }
        if (capability) this.metadataReads.add(capability);
        return Object.freeze({ kind: 'context-read', path: Object.freeze(ctxPath), valueKind: contextValueKind(ctxPath) });
      }
      const resource = ts.isIdentifier(current.expression) && scope.get(current.expression.text)?.resourceId;
      if (resource) {
        if (current.name.text !== 'byteLength') this.fail(current, 'PULSE_BINARY_RESOURCE_INVALID', 'Resource views expose byteLength and direct scalar reads only.');
        return Object.freeze({ kind: 'resource-read', version: 'pulse.binary-resource-read.v1', resourceId: resource, operation: 'byteLength', valueKind: 'number' });
      }
      const object = this.expression(current.expression, scope);
      let valueKind = 'unknown';
      if (object.valueKind.startsWith('fetch-outcome-')) {
        if (current.name.text === 'status') valueKind = 'string';
        else if (current.name.text === 'error') valueKind = 'object';
        else if (current.name.text === 'value') valueKind = object.valueKind === 'fetch-outcome-response' ? 'fetch-response' : object.valueKind === 'fetch-outcome-text' ? 'string' : 'json';
      }
      if (object.valueKind === 'fetch-response') {
        if (current.name.text === 'status') valueKind = 'number';
        else if (current.name.text === 'ok') valueKind = 'boolean';
        else if (current.name.text === 'headers') valueKind = 'headers';
        else this.fail(current, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, `Fetch response property .${current.name.text} is outside the canonical native response contract.`, { property: current.name.text });
      }
      const property = { kind: 'property', object, property: current.name.text, valueKind };
      const type = pureValues.readType(property, this.pureTypes);
      if (type) property.valueKind = pureValues.kind(type);
      property.valueKind = resultFacts.propertyKind(object, current.name.text, scope) || property.valueKind;
      return Object.freeze(property);
    }

    if (ts.isElementAccessExpression(current)) {
      if (current.questionDotToken) this.fail(current, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, 'Optional element access is outside the canonical native value model.');
      const element = { kind: 'element', object: this.expression(current.expression, scope), index: this.expression(current.argumentExpression, scope), valueKind: 'unknown' };
      const type = pureValues.readType(element, this.pureTypes, this.activeHelper?.pure === true);
      if (type) element.valueKind = pureValues.kind(type);
      return Object.freeze(element);
    }

    if (ts.isTypeOfExpression(current)) {
      return Object.freeze({ kind: 'unary', operator: 'typeof', value: this.expression(current.expression, scope), valueKind: 'string' });
    }

    if (ts.isVoidExpression(current)) {
      return Object.freeze({ kind: 'unary', operator: 'void', value: this.expression(current.expression, scope), valueKind: 'undefined' });
    }

    if (ts.isCallExpression(current)) return this.callExpression(current, scope);

    if (ts.isSpreadElement(current)) return Object.freeze({ kind: 'spread', value: this.expression(current.expression, scope), valueKind: 'unknown' });

    if (ts.isYieldExpression(current)) {
      this.fail(current, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EFFECT_INVALID, 'A generated yield must be consumed as an explicit native effect statement.');
      return Object.freeze({ kind: 'undefined', valueKind: 'undefined' });
    }

    this.fail(current, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, `Generated expression ${ts.SyntaxKind[current.kind]} is outside the canonical native value model.`, { syntax: ts.SyntaxKind[current.kind] });
    return Object.freeze({ kind: 'undefined', valueKind: 'undefined' });
  }

  callExpression(call, scope) {
    if (call.questionDotToken) this.fail(call, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, 'Optional calls are outside the canonical native value model.');
    const target = unwrap(call.expression);
    const resource = ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression) && scope.get(target.expression.text)?.resourceId;
    if (resource) {
      const utf8 = target.name.text === 'readUtf8';
      if (!['readU8', 'readU32LE', 'readF32LE', 'readUtf8'].includes(target.name.text) || call.arguments.length !== (utf8 ? 2 : 1) || target.questionDotToken || call.typeArguments?.length) {
        this.fail(call, 'PULSE_BINARY_RESOURCE_INVALID', 'Resource reads require numeric byte offset/length arguments.');
      }
      return Object.freeze({ kind: 'resource-read', version: utf8 ? 'pulse.binary-resource-utf8.v1' : 'pulse.binary-resource-read.v1', resourceId: resource, operation: target.name.text,
        offset: this.expression(call.arguments[0], scope), ...(utf8 ? { length: this.expression(call.arguments[1], scope) } : {}), valueKind: utf8 ? 'string' : 'number' });
    }
    const helper = ts.isIdentifier(target) && this.helperBodies.get(target.text);
    if (helper?.pure) {
      if (this.activeHelper || this.pureCallDepth) {
        this.fail(call, 'PULSE_NATIVE_PURE_HELPER_NESTING_UNSUPPORTED', 'Pure helper calls cannot nest in helpers or call arguments.');
      }
      this.pureCallDepth = (this.pureCallDepth || 0) + 1;
      const args = call.arguments.map(arg => this.expression(arg, scope));
      this.pureCallDepth--;
      if (args.length !== helper.parameters.length || args.some((arg, i) => arg.valueKind !== helper.parameters[i]?.valueKind && !(helper.parameters[i]?.borrow && arg.valueKind === 'json'))) {
        this.fail(call, 'PULSE_NATIVE_PURE_HELPER_ARGUMENT_UNSUPPORTED', 'Pure helper arguments must match their declared scalar or borrowed structural kinds.', { arguments: args.map((arg,i) => ({ index:i, actual:arg.valueKind, expected:helper.parameters[i]?.valueKind })) });
      }
      return Object.freeze({ kind: 'pure-helper-call', helperId: helper.id,
        ...((this.pureLoopDepth || this.readLoopDepth) ? { loopContract: contract.CANONICAL_NATIVE_PURE_LOOP_CALL_VERSION } : {}),
        arguments: Object.freeze(args), valueKind: helper.resultKind });
    }
    const ctxPath = contextPath(target, this.ctxName);
    if (ctxPath) {
      if (ctxPath.length === 1 && ctxPath[0] === 'call' && this.callableSource) {
        const name = ts.isIdentifier(call.arguments[0]) && call.arguments[0].text;
        const site = this.callableSource.sites.find(site => site.marker === name)
          || this.callableSource.sites.filter(site => !site.managed && !site.marker)[this.callableSites];
        const index = this.callableSource.callees.findIndex(callee => callee.identity === site?.target);
        const schemas = call.arguments[2];
        const pair = schemas && ts.isObjectLiteralExpression(schemas) && schemas.properties.length === 2
          && Object.fromEntries(schemas.properties.filter(ts.isPropertyAssignment).map(property =>
            [propertyName(this.sourceFile, property.name), ts.isStringLiteral(property.initializer) && property.initializer.text]));
        if (!site || (site.marker || site.localName) !== name || index < 0 || call.arguments.length !== 3 || call.typeArguments?.length
          || !pair || pair.inputSchema !== site.inputSchema || pair.outputSchema !== site.outputSchema) {
          this.fail(call, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, 'Callable source binding does not match admitted target and schemas.');
          return Object.freeze({ kind: 'undefined', valueKind: 'undefined' });
        }
        const argument = this.expression(call.arguments[1], scope);
        if (!['object', 'json', 'unknown'].includes(argument.valueKind)) this.fail(call.arguments[1],
          contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, 'Callable input must be a schema-bound object.');
        this.callableSites++;
        this.loweredCallableSites.add(site);
        return Object.freeze({ kind: 'callable-call', index, argument, valueKind: 'object', source: site.source });
      }
      const intrinsic = intrinsicForContextCall(ctxPath);
      if (!intrinsic) {
        this.fail(call, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, `Context call ctx.${ctxPath.join('.')} is not part of the canonical native intrinsic set.`, { path: ctxPath });
        return Object.freeze({ kind: 'intrinsic', name: `unsupported:${ctxPath.join('.')}`, arguments: Object.freeze([]), valueKind: 'unknown' });
      }
      const argumentsArray = call.arguments.map((argument) => this.expression(argument, scope));
      if (['state.get', 'state.set'].includes(intrinsic[0])) {
        const expected = intrinsic[0] === 'state.get' ? 1 : 2;
        if (call.arguments.length !== expected) {
          this.fail(call, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, `${intrinsic[0]} requires exactly ${expected} argument(s).`, { intrinsic: intrinsic[0], argumentCount: call.arguments.length });
        }
        if (argumentsArray[0] && argumentsArray[0].valueKind !== 'string') {
          this.fail(call.arguments[0] || call, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, `${intrinsic[0]} requires a string key.`, { intrinsic: intrinsic[0], argument: 'key', valueKind: argumentsArray[0].valueKind });
        }
        if (intrinsic[0] === 'state.set' && argumentsArray[1] && argumentsArray[1].valueKind !== 'string') {
          this.fail(call.arguments[1] || call, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, 'state.set requires a string value.', { intrinsic: intrinsic[0], argument: 'value', valueKind: argumentsArray[1].valueKind });
        }
      }
      return Object.freeze({
        kind: 'intrinsic',
        name: intrinsic[0],
        arguments: Object.freeze(argumentsArray),
        valueKind: intrinsic[1]
      });
    }

    if (ts.isIdentifier(target) && this.compilerOwnedCalls.has(target.text) && this.compilerOwnedIntrinsics.has(target.text)) {
      const intrinsic = this.compilerOwnedIntrinsics.get(target.text);
      if (this.packageApplication?.intrinsic === intrinsic[0]) return Object.freeze({
        kind: 'intrinsic', name: 'package.application', arguments: Object.freeze([]), valueKind: 'response'
      });
      return Object.freeze({
        kind: 'intrinsic',
        name: intrinsic[0],
        arguments: Object.freeze(call.arguments.map((argument) => this.expression(argument, scope))),
        valueKind: intrinsic[1]
      });
    }

    if (ts.isPropertyAccessExpression(target)) {
      const receiver = this.expression(target.expression, scope);
      const method = target.name.text;
      if (method === 'trim' && !target.questionDotToken && !call.questionDotToken && call.arguments.length === 0) {
        return Object.freeze({ kind: 'method-call', receiver, method: 'string.trim', arguments: Object.freeze([]), valueKind: 'string' });
      }
      if (!FETCH_RESPONSE_METHODS.has(method) || receiver.valueKind !== 'fetch-response') {
        this.fail(call, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, `Method call .${method}() is outside the canonical native fetch-response contract.`, { method, receiverKind: receiver.valueKind });
      }
      let valueKind = 'unknown';
      if (method === 'json') valueKind = 'json';
      else if (method === 'text') valueKind = 'string';
      else if (method === 'header') valueKind = 'string-or-undefined';
      return Object.freeze({
        kind: 'method-call',
        receiver,
        method,
        arguments: Object.freeze(call.arguments.map((argument) => this.expression(argument, scope))),
        valueKind
      });
    }

    this.fail(call, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, 'Direct function calls are outside the canonical native value model.', { callee: target.getText(this.sourceFile) });
    return Object.freeze({ kind: 'intrinsic', name: 'unsupported:call', arguments: Object.freeze([]), valueKind: 'unknown' });
  }

  assignmentTarget(node, scope) {
    const target = this.expression(node, scope);
    if (target.kind === 'property' || target.kind === 'element') resultFacts.invalidate(scope);
    if (target.kind === 'local' && scope.get(target.name)?.declaration === 'const') {
      this.fail(node, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EXPRESSION_UNSUPPORTED, 'A const local cannot be reassigned.', { name: target.name });
    }
    return target;
  }

  allocateLocal(name, valueKind, statementPath, declaration) {
    this.localIndex += 1;
    const local = Object.freeze({
      id: this.activeHandler ? `local:${this.activeHandler.stableId}:${++this.handlerLocalIndex}` : `local-${this.localIndex}`,
      scopeId: this.activeHelper?.id || (this.activeHandler ? this.activeHandler.stableId : 'entry'),
      ...(this.activeHandler ? { routerEntryStableId: this.activeHandler.stableId } : {}),
      name: String(name),
      valueKind: contract.CANONICAL_NATIVE_VALUE_KINDS.includes(valueKind) ? valueKind : 'unknown',
      declaration,
      statementPath
    });
    this.locals.push(local);
    if (pureValues.scalar(valueKind)) this.pureTypes.set(local.id, valueKind);
    this.summary.localCount += 1;
    return local;
  }

  pulseYield(expression) {
    let current = unwrap(expression);
    let decoder;
    if (current && ts.isCallExpression(current) && ts.isPropertyAccessExpression(unwrap(current.expression))) {
      const target = unwrap(current.expression);
      const receiver = unwrap(target.expression);
      if (receiver && ts.isYieldExpression(receiver) && ['json', 'text'].includes(target.name.text)) {
        decoder = Object.freeze({
          kind: target.name.text,
          arguments: Object.freeze(current.arguments.map((argument) => argument))
        });
        current = receiver;
      }
    }
    if (!current || !ts.isYieldExpression(current) || !current.expression) return undefined;
    const call = unwrap(current.expression);
    if (!call || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(unwrap(call.expression))) return undefined;
    const target = unwrap(call.expression);
    if (!ts.isIdentifier(unwrap(target.expression)) || unwrap(target.expression).text !== PULSE_RUNTIME_PARAMETER) return undefined;
    if (!['effect', 'group', 'collection'].includes(target.name.text)) return undefined;
    return Object.freeze({ mode: target.name.text, call, decoder });
  }

  markerFields(marker) {
    if (!marker || !ts.isObjectLiteralExpression(unwrap(marker))) {
      this.fail(marker || this.handler, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EFFECT_INVALID, 'Canonical native effects require an object-literal marker.');
      return new Map();
    }
    const fields = new Map();
    for (const property of unwrap(marker).properties) {
      if (!ts.isPropertyAssignment(property)) {
        this.fail(property, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EFFECT_INVALID, 'Canonical native effect markers may contain only static property assignments.');
        continue;
      }
      const name = propertyName(this.sourceFile, property.name);
      if (!name || fields.has(name)) {
        this.fail(property, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EFFECT_INVALID, 'Canonical native effect marker fields must have unique static names.', { name });
        continue;
      }
      fields.set(name, property.initializer);
    }
    return fields;
  }

  prepareEffect(marker, continuationId, scope, statementPath, result, groupIndex) {
    const fields = this.markerFields(marker);
    const effectId = literalString(fields.get('id'));
    const kind = literalString(fields.get('kind'));
    const site = effectId ? this.effectSites.get(effectId) : undefined;
    if (site?.fetchErrors === 'collect' || site?.fetchTiming || site?.decoder === 'jsonWithStatus') {
      const args = fields.get('projectionArgs');
      result = Object.freeze({ ...result, decoder: site.decoder ? this.decoderPlan({ kind: site.decoder,
        arguments: args && ts.isArrayLiteralExpression(args) ? [...args.elements] : [] }, scope) : undefined });
    }
    const continuation = this.continuationSites.get(continuationId);
    if (!effectId || !kind || !site) {
      this.fail(marker, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EFFECT_INVALID, 'Generated effect marker must identify a known canonical effect site.', { effectId, kind, continuationId });
    } else if (String(site.kind) !== kind) {
      this.fail(marker, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EFFECT_MISMATCH, `Generated effect ${effectId} kind ${kind} does not match canonical metadata ${site.kind}.`, { effectId, generatedKind: kind, metadataKind: site.kind });
    }
    if (!continuation || (effectId && !continuation.effectIds.includes(effectId))) {
      this.fail(marker, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.CONTINUATION_MISMATCH, `Effect ${effectId || '<unknown>'} does not belong to continuation ${continuationId}.`, { effectId, continuationId });
    }

    const inputs = [];
    for (const [name, value] of fields) {
      if (EFFECT_STATIC_FIELDS.has(name)) continue;
      inputs.push(Object.freeze({ name, value: this.expression(value, scope) }));
    }
    this.effectOrder += 1;
    const record = Object.freeze({
      order: this.effectOrder,
      id: effectId || `invalid-effect-${this.effectOrder}`,
      ...(this.activeHelper ? { helperId: this.activeHelper.id } : {}),
      kind: kind || 'invalid',
      providerKind: site && site.providerKind ? String(site.providerKind) : undefined,
      operation: site && site.operation ? String(site.operation) : undefined,
      capability: site && site.capability ? String(site.capability) : undefined,
      grouped: Boolean(site && site.grouped),
      groupIndex: Number.isInteger(groupIndex) ? groupIndex : undefined,
      resource: cloneJson(site && site.resource),
      package: site && site.package ? String(site.package) : undefined,
      contractId: site && site.contractId ? String(site.contractId) : undefined,
      declaredResult: site && site.result ? String(site.result) : undefined,
      decoder: site && site.decoder ? String(site.decoder) : null,
      ...(site?.fetchErrors === 'collect' ? { fetchErrors: 'collect' } : {}),
      ...(site?.fetchTiming ? { fetchTiming: true } : {}),
      ...(site?.borrowedValue && result?.mode === 'bind' ? { borrowedValue: cloneJson(site.borrowedValue) } : {}),
      continuationId,
      statementPath,
      source: Object.freeze({ file: this.metadata.file, ...(cloneJson(site && site.position) || {}) }),
      routeStableId: site && site.routeStableId ? String(site.routeStableId) : undefined,
      routeRuntimeId: site && Number.isInteger(site.routeRuntimeId) ? site.routeRuntimeId : undefined,
      routeMethod: site && site.routeMethod ? String(site.routeMethod) : undefined,
      routePath: site && site.routePath ? String(site.routePath) : undefined,
      routerEntryStableId: site && site.routerEntryStableId ? String(site.routerEntryStableId) : undefined,
      routerEntryKind: site && site.routerEntryKind ? String(site.routerEntryKind) : undefined,
      routerEntryIndex: site && Number.isInteger(site.routerEntryIndex) ? site.routerEntryIndex : undefined,
      routerEntryPath: site && site.routerEntryPath ? String(site.routerEntryPath) : undefined,
      applicationEntryStableId: site && site.applicationEntryStableId ? String(site.applicationEntryStableId) : undefined,
      applicationEntryKind: site && site.applicationEntryKind ? String(site.applicationEntryKind) : undefined,
      applicationEntryPlane: site && site.applicationEntryPlane ? String(site.applicationEntryPlane) : undefined,
      applicationEntryIndex: site && Number.isInteger(site.applicationEntryIndex) ? site.applicationEntryIndex : undefined,
      eventStableId: site && site.eventStableId ? String(site.eventStableId) : undefined,
      eventRuntimeId: site && Number.isInteger(site.eventRuntimeId) ? site.eventRuntimeId : undefined,
      eventType: site && site.eventType ? String(site.eventType) : undefined,
      eventSchemaId: site && site.eventSchemaId !== undefined ? site.eventSchemaId : undefined,
      inputs: Object.freeze(inputs),
      result
    });
    this.effects.push(record);
    this.summary.effectCount += 1;
    this.effectOccurrences.set(record.id, (this.effectOccurrences.get(record.id) || 0) + 1);
    this.continuationOccurrences.set(continuationId, statementPath);
    return record;
  }

  decoderPlan(decoder, scope) {
    if (!decoder) return undefined;
    return Object.freeze({
      kind: decoder.kind,
      arguments: Object.freeze(decoder.arguments.map((argument) => this.expression(argument, scope)))
    });
  }

  lowerVariableStatement(statement, scope, pathParts, depth) {
    const out = [];
    const declaration = declarationKind(statement);
    for (let index = 0; index < statement.declarationList.declarations.length; index += 1) {
      const item = statement.declarationList.declarations[index];
      const itemPath = formatStatementPath(statement.declarationList.declarations.length === 1 ? pathParts : [...pathParts, 'declaration', index]);
      const initializer = item.initializer && unwrap(item.initializer);
      if (initializer && ts.isCallExpression(initializer) && contextPath(initializer.expression, this.ctxName)?.join('.') === 'resources.map') {
        const id = literalString(initializer.arguments[0]);
        if (declaration !== 'const' || !ts.isIdentifier(item.name) || initializer.arguments.length !== 1
          || initializer.typeArguments?.length || initializer.questionDotToken || !id || !this.resources?.records.some(record => record.id === id)) {
          this.fail(item, 'PULSE_BINARY_RESOURCE_INVALID', 'Resource mapping requires a const binding and one declared literal identity.'); continue;
        }
        this.usedResources.add(id);
        scope.set(item.name.text, Object.freeze({ name: item.name.text, resourceId: id, declaration: 'const' }));
        continue;
      }
      if (initializer && ts.isCallExpression(initializer) && contextPath(initializer.expression, this.ctxName)?.join('.') === 'workspace.numbers') {
        const arg = initializer.arguments[0], capacity = arg && ts.isNumericLiteral(arg) ? Number(arg.text) : 0;
        if (declaration !== 'const' || !ts.isIdentifier(item.name) || initializer.arguments.length !== 1 || this.activeHelper
          || this.pureLoopDepth || this.readLoopDepth || !Number.isInteger(capacity) || capacity < 1 || capacity > 1024
          || this.numericWorkspaces.length >= 4 || initializer.typeArguments?.length || initializer.questionDotToken) {
          this.fail(item, 'PULSE_NUMERIC_WORKSPACE_INVALID', 'Workspace requires a literal capacity 1..1024, outside loops/helpers, at most four per plan.'); continue;
        }
        const workspaceId = 'workspace-' + this.numericWorkspaces.length;
        this.numericWorkspaces.push(Object.freeze({ id: workspaceId, capacity }));
        scope.set(item.name.text, Object.freeze({ name: item.name.text, workspaceId, declaration: 'const' }));
        out.push(Object.freeze({ kind: 'expression', expression: Object.freeze({ kind: 'workspace-init', version: 'pulse.numeric-workspace.v1', workspaceId, valueKind: 'undefined' }), statementPath: itemPath }));
        continue;
      }
      const helperYield = item.initializer && unwrap(item.initializer);
      const helperCall = helperYield && ts.isYieldExpression(helperYield) && helperYield.asteriskToken && unwrap(helperYield.expression);
      const helper = helperCall && ts.isCallExpression(helperCall) && ts.isIdentifier(helperCall.expression) && this.helperBodies.get(helperCall.expression.text);
      if (helper) {
        if (this.activeHelper || !ts.isIdentifier(item.name) || this.pureLoopDepth) {
          this.fail(item, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.PLAN_INVALID, 'Helper calls require a direct binding outside pure loops and cannot nest.'); continue;
        }
        const args = helperCall.arguments.map(arg => this.expression(arg, scope));
        if (args.length !== helper.parameters.length || args.some((arg, i) => arg.valueKind !== helper.parameters[i]?.valueKind)) {
          this.fail(item, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.PLAN_INVALID, 'Helper inputs must match their explicit scalar types.'); continue;
        }
        const local = this.allocateLocal(item.name.text, this.helpers.find(h => h.id === helper.id)?.resultKind || 'unknown', itemPath, declaration);
        scope.set(local.name, local);
        out.push(Object.freeze({ kind: 'helper-call', helperId: helper.id, callerEntryId: this.activeHandler?.stableId || this.activeEntry?.stableId, arguments: Object.freeze(args), localId: local.id, statementPath: itemPath,
          ...(this.readLoopDepth ? { loopContract: contract.CANONICAL_READ_LOOP_CONTRACT.helperCallVersion } : {}) }));
        continue;
      }
      const yielded = item.initializer ? this.pulseYield(item.initializer) : undefined;

      if (yielded && yielded.mode === 'collection') {
        const [factories, continuation, input, capacity, decoders] = yielded.call.arguments;
        const max = capacity && ts.isNumericLiteral(capacity) && Number(capacity.text);
        const continuationId = literalString(continuation);
        if (!ts.isIdentifier(item.name) || !continuationId || !Number.isInteger(max) || max < 1 || max > 32
          || !ts.isArrayLiteralExpression(factories) || factories.elements.length !== max
          || !ts.isArrayLiteralExpression(decoders) || decoders.elements.length !== max) {
          this.fail(item, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.PLAN_INVALID, 'Invalid bounded collection marker.'); continue;
        }
        const inputValue = this.expression(input, scope);
        const output = this.allocateLocal(item.name.text, 'array', itemPath, declaration);
        const results = [], prepared = [];
        for (let slot = 0; slot < max; slot++) {
          const factory = factories.elements[slot], decode = decoders.elements[slot];
          if (!ts.isArrowFunction(factory) || factory.parameters.length || !ts.isArrayLiteralExpression(decode)) {
            this.fail(item, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.PLAN_INVALID, 'Invalid collection template.'); continue;
          }
          const marker = unwrap(factory.body);
          const effectId = literalString(this.markerFields(marker).get('id'));
          const site = this.effectSites.get(effectId);
          const decoder = decode.elements.length ? this.decoderPlan({ kind: literalString(decode.elements[0]), arguments: [...decode.elements].slice(1) }, scope) : undefined;
          const local = this.allocateLocal(`${item.name.text}__slot${slot}`, resultKindForEffect(site || {}, decoder), itemPath, declaration);
          const result = Object.freeze({ mode: 'bind', localId: local.id, localName: local.name, valueKind: local.valueKind, decoder });
          prepared.push(this.prepareEffect(marker, continuationId, scope, itemPath, result, slot));
          results.push(Object.freeze({ effectId, localId: local.id, localName: local.name, valueKind: local.valueKind }));
        }
        scope.set(output.name, output);
        out.push(Object.freeze({ kind: 'effect-collection', version: 'pulse.effect-collection.v1', max,
          input: inputValue, localId: output.id, continuationId, effectIds: Object.freeze(prepared.map(e => e.id)),
          results: Object.freeze(results), statementPath: itemPath }));
        continue;
      }

      if (yielded && yielded.mode === 'group') {
        if (!ts.isArrayBindingPattern(item.name) || statement.declarationList.declarations.length !== 1) {
          this.fail(item, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.BINDING_UNSUPPORTED, 'Grouped canonical effects require one array binding declaration.');
          continue;
        }
        const markersNode = yielded.call.arguments[0];
        const continuationId = literalString(yielded.call.arguments[1]);
        if (!markersNode || !ts.isArrayLiteralExpression(unwrap(markersNode)) || !continuationId) {
          this.fail(item, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EFFECT_INVALID, 'Grouped canonical effects require an effect-marker array and literal continuation ID.');
          continue;
        }
        const markers = unwrap(markersNode).elements;
        const bindings = item.name.elements;
        if (markers.length !== bindings.length) {
          this.fail(item, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EFFECT_MISMATCH, 'Grouped effect marker and binding counts differ.', { markers: markers.length, bindings: bindings.length });
        }
        const results = [];
        const prepared = [];
        for (let groupIndex = 0; groupIndex < markers.length; groupIndex += 1) {
          const binding = bindings[groupIndex];
          if (!binding || ts.isOmittedExpression(binding) || !ts.isIdentifier(binding.name)) {
            this.fail(binding || item, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.BINDING_UNSUPPORTED, 'Grouped effect results require simple local bindings.', { groupIndex });
            continue;
          }
          const markerFields = this.markerFields(markers[groupIndex]);
          const effectId = literalString(markerFields.get('id'));
          const site = effectId ? this.effectSites.get(effectId) : undefined;
          const local = this.allocateLocal(binding.name.text, resultKindForEffect(site || {}, undefined), itemPath, declaration);
          scope.set(local.name, local);
          const result = Object.freeze({ mode: 'bind', localId: local.id, localName: local.name, valueKind: local.valueKind });
          prepared.push(this.prepareEffect(markers[groupIndex], continuationId, scope, itemPath, result, groupIndex));
          results.push(Object.freeze({ effectId: effectId || `invalid-effect-${groupIndex + 1}`, localId: local.id, localName: local.name, valueKind: local.valueKind }));
        }
        this.summary.effectGroupCount += 1;
        out.push(Object.freeze({
          kind: 'effect-group',
          continuationId,
          effectIds: Object.freeze(prepared.map((effect) => effect.id)),
          results: Object.freeze(results),
          statementPath: itemPath
        }));
        continue;
      }

      if (yielded && yielded.mode === 'effect') {
        if (!ts.isIdentifier(item.name)) {
          this.fail(item, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.BINDING_UNSUPPORTED, 'Canonical effect results require a simple local binding.');
          continue;
        }
        const continuationId = literalString(yielded.call.arguments[1]);
        const marker = yielded.call.arguments[0];
        if (!continuationId || !marker) {
          this.fail(item, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EFFECT_INVALID, 'Canonical effect requires a marker and literal continuation ID.');
          continue;
        }
        const fields = this.markerFields(marker);
        const effectId = literalString(fields.get('id'));
        const site = effectId ? this.effectSites.get(effectId) : undefined;
        const decoder = this.decoderPlan(yielded.decoder, scope);
        const local = this.allocateLocal(item.name.text, resultKindForEffect(site || {}, decoder), itemPath, declaration);
        const result = Object.freeze({ mode: 'bind', localId: local.id, localName: local.name, valueKind: local.valueKind, decoder });
        const effect = this.prepareEffect(marker, continuationId, scope, itemPath, result);
        const resultType = pureValues.effectType(effect, this.pureTypes.schemas);
        if (resultType) this.pureTypes.set(local.id, resultType);
        scope.set(local.name, resultFacts.bind(local, effect));
        out.push(Object.freeze({ kind: 'effect', effectId: effect.id, continuationId, result: effect.result, statementPath: itemPath }));
        continue;
      }

      if (!ts.isIdentifier(item.name)) {
        this.fail(item, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.BINDING_UNSUPPORTED, 'Canonical native locals require simple identifier bindings outside compiler-owned effect groups.', { binding: item.name.getText(this.sourceFile) });
        continue;
      }
      let value = item.initializer ? this.expression(item.initializer, scope) : Object.freeze({ kind: 'undefined', valueKind: 'undefined' });
      const callableInput = this.options.callableBoundary && this.metadata.sourceHelpers?.length && !this.activeHelper
        && item.name.text === this.options.callableBoundary.inputName && value.kind === 'undefined';
      if (callableInput) value = Object.freeze({ kind: 'callable-input', valueKind: 'object' });
      const local = this.allocateLocal(item.name.text, value.valueKind || 'unknown', itemPath, declaration);
      const type = callableInput
        ? pureValues.schemaType(this.pureTypes.schemas.schemas.find(s => s.id === this.options.callableBoundary.inputSchema)?.root)
        : pureValues.readType(value, this.pureTypes, this.activeHelper?.pure === true);
      if (type) this.pureTypes.set(local.id, type);
      scope.set(local.name, local);
      out.push(Object.freeze({ kind: 'local', localId: local.id, name: local.name, declaration, valueKind: local.valueKind, value, statementPath: itemPath }));
    }
    return out;
  }

  lowerEffectStatement(expression, scope, statementPath, resultMode) {
    const yielded = this.pulseYield(expression);
    if (!yielded || yielded.mode !== 'effect') return undefined;
    const continuationId = literalString(yielded.call.arguments[1]);
    const marker = yielded.call.arguments[0];
    if (!continuationId || !marker) {
      this.fail(expression, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EFFECT_INVALID, 'Canonical effect requires a marker and literal continuation ID.');
      return undefined;
    }
    const fields = this.markerFields(marker);
    const effectId = literalString(fields.get('id'));
    const site = effectId ? this.effectSites.get(effectId) : undefined;
    const continuation = this.continuationSites.get(continuationId);
    const result = Object.freeze({
      mode: resultMode,
      valueKind: resultKindForEffect(site || {}, undefined, continuation, resultMode)
    });
    const effect = this.prepareEffect(marker, continuationId, scope, statementPath, result);
    return Object.freeze({ kind: 'effect', effectId: effect.id, continuationId, result, statementPath });
  }

  lowerLogStatement(expression, scope, statementPath) {
    const current = unwrap(expression);
    if (!current || !ts.isCallExpression(current)) return undefined;
    const parts = contextPath(current.expression, this.ctxName);
    if (!parts || parts.length !== 2 || parts[0] !== 'log') return undefined;
    const name = parts[1];
    const level = loggingContract.LOG_METHOD_LEVELS[name];
    if (!level) return undefined;
    if (current.arguments.length !== 1) {
      this.fail(
        current,
        contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.LOG_INVALID,
        `ctx.log.${name} requires exactly one string message.`,
        { level: name, arguments: current.arguments.length }
      );
      return [];
    }
    if (!loggingContract.logStatementEnabled(level, this.reporting.level)) {
      this.prunedLogCount += 1;
      return [];
    }
    const message = this.expression(current.arguments[0], scope);
    if (message.valueKind !== 'string') {
      this.fail(
        current.arguments[0],
        contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.LOG_INVALID,
        `ctx.log.${name} requires a string message on the Native target.`,
        { level: name, valueKind: message.valueKind }
      );
      return [];
    }
    this.enabledLogCount += 1;
    return [Object.freeze({
      kind: 'expression',
      expression: Object.freeze({
        kind: 'intrinsic',
        name: 'logging.emit',
        arguments: Object.freeze([
          Object.freeze({ kind: 'literal', value: level, valueKind: 'number' }),
          message
        ]),
        valueKind: 'undefined'
      }),
      statementPath
    })];
  }

  statement(statement, scope, pathParts, depth) {
    if (ts.isFunctionDeclaration(statement) && this.helperBodies.has(statement.name?.text)) {
      const helper = this.helperBodies.get(statement.name.text);
      if (this.activeHelper || this.activeHandler) { this.fail(statement, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.PLAN_INVALID, 'Helper declarations require the entry owner.'); return []; }
      this.activeHelper = helper;
      const start = this.locals.length, helperScope = new Map();
      const parameters = helper.parameters.map(parameter => {
        const local = this.allocateLocal(parameter.name, parameter.valueKind, `helpers.${helper.id}.parameters`, 'const');
        this.pureTypes ||= new Map();
        this.pureTypes.set(local.id, parameter.borrow?.type || parameter.valueKind);
        helperScope.set(parameter.name, local);
        return { ...parameter, localId: local.id };
      });
      const body = this.statementList(statement.body.statements, helperScope, ['helpers', helper.id, 'body'], 0);
      const resultKinds = new Set();
      const visitor = s => { if (s.kind === 'return') resultKinds.add(s.value.valueKind); }; visitor.expression = () => {};
      walkStatements(body, visitor);
      const resultKind = resultKinds.size === 1 ? [...resultKinds][0] : 'unknown';
      if (helper.pure && resultKind !== helper.resultKind) this.fail(statement, 'PULSE_NATIVE_PURE_HELPER_RESULT_UNSUPPORTED', 'Pure helper return paths must match the declared scalar result.');
      this.helpers.push({ resultKind, version: helper.pure ? contract.CANONICAL_NATIVE_PURE_HELPER_VERSION : 'pulse.canonical-native-helper.v1', id: helper.id, source: helper.source,
        parameters, localIds: this.locals.slice(start).map(local => local.id), body,
        frame: { lifetime: 'invocation', reset: 'call', suspension: helper.pure ? 'none' : 'retain', nesting: false },
        outputs: helper.pure ? ['value', 'failure'] : ['value', 'suspend', 'failure'] });
      this.activeHelper = undefined;
      return [];
    }
    if (ts.isFunctionDeclaration(statement) && this.routerBodies.has(statement.name?.text)) return [];
    if (ts.isReturnStatement(statement)) {
      const call = this.lowerHandlerCall(statement);
      if (call) return call;
    }
    const statementPath = formatStatementPath(pathParts);
    this.summary.maxStatementDepth = Math.max(this.summary.maxStatementDepth, depth);

    if (ts.isBlock(statement)) return this.statementList(statement.statements, new Map(scope), [...pathParts, 'body'], depth + 1);

    if (ts.isVariableStatement(statement)) return this.lowerVariableStatement(statement, scope, pathParts, depth);

    if (ts.isForStatement(statement)) {
      // A later iteration can observe a write through an alias in an earlier
      // iteration. Retire outer facts before lowering any loop-body read.
      const writesProperty = node => {
        const target = ts.isBinaryExpression(node) && ASSIGNMENT_OPERATORS.has(node.operatorToken.getText(this.sourceFile)) ? unwrap(node.left)
          : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && UPDATE_OPERATORS.has(ts.tokenToString(node.operator)) ? unwrap(node.operand) : undefined;
        return target && (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target))
          || Boolean(ts.forEachChild(node, child => writesProperty(child) || undefined));
      };
      if (writesProperty(statement)) resultFacts.invalidate(scope);
      const readLoop = containsYield(statement);
      const loop = readLoop
        ? inspectBoundedReadLoop(statement, { ctxName: this.ctxName, headerOnly: true })
        : inspectBoundedPureLoop(statement, { resourceReadForCall: call => ts.isPropertyAccessExpression(call.expression) && ts.isIdentifier(call.expression.expression) && scope.get(call.expression.expression.text)?.resourceId && ['readU8', 'readU32LE', 'readF32LE', 'readUtf8'].includes(call.expression.name.text), ctxName: this.ctxName, pureHelper: this.activeHelper?.pure === true,
          pureHelperForCall: call => ts.isIdentifier(call.expression) && this.helperBodies.get(call.expression.text)?.pure });
      for (const error of loop.errors) this.fail(error.node, readLoop ? 'PULSE_CANONICAL_READ_LOOP_UNSUPPORTED' : 'PULSE_CANONICAL_PURE_LOOP_UNSUPPORTED', error.message);
      if (loop.errors.length) return [];
      if (readLoop && (this.readLoopDepth || this.pureLoopDepth)) {
        this.fail(statement, 'PULSE_CANONICAL_READ_LOOP_UNSUPPORTED', 'Effect loops cannot nest inside another loop.'); return [];
      }
      const loopScope = new Map(scope);
      const local = this.allocateLocal(loop.name, 'number', statementPath, 'let');
      loopScope.set(loop.name, local);
      const depthField = readLoop ? 'readLoopDepth' : 'pureLoopDepth';
      const previousDepth = this[depthField] || 0;
      this[depthField] = previousDepth + 1;
      const body = this.statement(statement.statement, loopScope, [...pathParts, 'body'], depth + 1);
      this[depthField] = previousDepth;
      return [Object.freeze({ kind: readLoop ? 'read-loop' : 'pure-loop', localId: local.id, maxIterations: loop.maxIterations,
        ...(readLoop ? { version: contract.CANONICAL_READ_LOOP_CONTRACT.version,
          initial: this.expression(statement.initializer.declarations[0].initializer, loopScope),
          increment: this.expression(statement.incrementor, loopScope) } : {}),
        test: this.expression(statement.condition, loopScope), body: Object.freeze(body), statementPath })];
    }
    if ((ts.isBreakStatement(statement) || ts.isContinueStatement(statement)) && (this.pureLoopDepth || this.readLoopDepth) && !statement.label) {
      return [Object.freeze({ kind: ts.isBreakStatement(statement) ? 'break' : 'continue', statementPath })];
    }

    if (ts.isIfStatement(statement)) {
      this.summary.branchCount += 1;
      const thenScope = new Map(scope);
      const elseScope = new Map(scope);
      const test = this.expression(statement.expression, scope);
      resultFacts.refine(test, true, thenScope);
      resultFacts.refine(test, false, elseScope);
      // A const primitive cannot change between this guard and a branch read.
      // A returning branch also lets its surviving sibling dominate later reads.
      if (test.kind === 'binary' && ['===', '!=='].includes(test.operator)) {
        const read = test.left.kind === 'undefined' ? test.right : test.right.kind === 'undefined' ? test.left : undefined;
        const local = read?.kind === 'local' ? scope.get(read.name) : undefined;
        if (local?.declaration === 'const' && local.valueKind === 'string-or-undefined') {
          (test.operator === '!==' ? thenScope : elseScope).set(local.name, Object.freeze({ ...local, valueKind: 'string' }));
        }
      }
      const previousEntry = this.activeEntry;
      const entryGuard = test.kind === 'binary' && test.operator === '===' && test.left?.kind === 'local'
        && test.left.name === '__pulse_router_cursor' && test.right?.kind === 'literal'
        && this.metadata.router?.entries?.find(entry => entry.index === test.right.value);
      if (entryGuard) this.activeEntry = entryGuard;
      const thenBody = ts.isBlock(statement.thenStatement)
        ? this.statementList(statement.thenStatement.statements, thenScope, [...pathParts, 'then'], depth + 1)
        : this.statement(statement.thenStatement, thenScope, [...pathParts, 'then', 0], depth + 1);
      this.activeEntry = previousEntry;
      const elseBody = !statement.elseStatement
        ? []
        : ts.isBlock(statement.elseStatement)
          ? this.statementList(statement.elseStatement.statements, elseScope, [...pathParts, 'else'], depth + 1)
          : this.statement(statement.elseStatement, elseScope, [...pathParts, 'else', 0], depth + 1);
      const returns = body => {
        const last = body.at(-1);
        return last?.kind === 'return' || last?.kind === 'if' && returns(last.then) && returns(last.else);
      };
      const thenReturns = returns(thenBody), elseReturns = returns(elseBody);
      resultFacts.join(scope, thenScope, elseScope, thenReturns, elseReturns);
      for (const [name, original] of scope) {
        if (original.declaration !== 'const' || original.valueKind !== 'string-or-undefined') continue;
        const yes = thenScope.get(name)?.valueKind === 'string';
        const no = elseScope.get(name)?.valueKind === 'string';
        if (thenReturns && no || elseReturns && yes || yes && no) {
          scope.set(name, Object.freeze({ ...original, valueKind: 'string' }));
        }
      }
      return [Object.freeze({
        kind: 'if',
        test,
        then: Object.freeze(thenBody),
        else: Object.freeze(elseBody),
        statementPath
      })];
    }

    if (ts.isReturnStatement(statement)) {
      this.summary.returnCount += 1;
      if (!statement.expression) return [Object.freeze({ kind: 'return', value: Object.freeze({ kind: 'undefined', valueKind: 'undefined' }), statementPath })];
      const effect = this.lowerEffectStatement(statement.expression, scope, statementPath, 'return');
      if (effect) return [effect];
      return [Object.freeze({ kind: 'return', value: this.expression(statement.expression, scope), statementPath })];
    }

    if (ts.isExpressionStatement(statement)) {
      const log = this.lowerLogStatement(statement.expression, scope, statementPath);
      if (log) return log;
      const effect = this.lowerEffectStatement(statement.expression, scope, statementPath, 'discard');
      if (effect) return [effect];
      return [Object.freeze({ kind: 'expression', expression: this.expression(statement.expression, scope), statementPath })];
    }

    if (ts.isEmptyStatement(statement)) return [];

    this.fail(statement, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.STATEMENT_UNSUPPORTED, `Generated statement ${ts.SyntaxKind[statement.kind]} is outside the canonical native control-flow model.`, { syntax: ts.SyntaxKind[statement.kind] });
    return [];
  }

  statementList(statements, scope, pathParts, depth) {
    const out = [];
    for (let index = 0; index < statements.length; index += 1) {
      const lowered = this.statement(statements[index], scope, [...pathParts, index], depth);
      for (const item of lowered) {
        out.push(item);
        this.summary.statementCount += 1;
      }
    }
    return out;
  }

  lowerHandlerCall(statement) {
    const yielded = unwrap(statement.expression);
    if (!yielded || !ts.isYieldExpression(yielded) || !yielded.asteriskToken) return undefined;
    const call = unwrap(yielded.expression);
    const entry = call && ts.isCallExpression(call) && ts.isIdentifier(call.expression)
      && this.routerBodies.get(call.expression.text);
    if (!entry) return undefined;
    const node = this.bodyNodes.get(entry.nativeBody.name);
    if (this.activeHandler || !node?.body || call.arguments.length || this.handlers.some(handler => handler.id === entry.stableId)) {
      this.fail(statement, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.PLAN_INVALID, 'Private Router bodies require one non-recursive terminal call.');
      return [];
    }
    const localStart = this.locals.length;
    this.activeHandler = entry;
    this.handlerLocalIndex = 0;
    const body = this.statementList(node.body.statements, new Map(), ['handlers', entry.stableId, 'body'], 0);
    this.activeHandler = undefined;
    this.handlers.push(Object.freeze({
      version: contract.CANONICAL_NATIVE_HANDLER_BODY_VERSION,
      id: entry.stableId,
      handlerId: entry.handlerId,
      family: 'terminal-route',
      source: deepFreeze(cloneJson(entry.nativeBody.source)),
      localIds: Object.freeze(this.locals.slice(localStart).map(local => local.id)),
      body: Object.freeze(body)
    }));
    return [Object.freeze({ kind: 'handler-call', handlerId: entry.stableId })];
  }

  reconcile() {
    const expectedEffectIds = (this.metadata.effectSites || []).map((site) => String(site.id));
    const actualEffectIds = this.effects.map((site) => site.id);
    if (JSON.stringify(actualEffectIds) !== JSON.stringify(expectedEffectIds)) {
      this.fail(this.handler || this.sourceFile, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EFFECT_MISMATCH, 'Native-plan effect order does not match canonical compiler metadata.', { expectedEffectIds, actualEffectIds });
    }
    for (const effectId of expectedEffectIds) {
      if (this.effectOccurrences.get(effectId) !== 1) this.fail(this.handler || this.sourceFile, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.EFFECT_MISMATCH, `Canonical effect ${effectId} must appear exactly once in the native plan.`, { effectId, occurrences: this.effectOccurrences.get(effectId) || 0 });
    }
    for (const site of this.metadata.continuationSites || []) {
      if (!this.continuationOccurrences.has(String(site.id))) this.fail(this.handler || this.sourceFile, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.CONTINUATION_MISMATCH, `Canonical continuation ${site.id} is not represented in the native plan.`, { continuationId: site.id });
    }
  }

  build() {
    if (!this.handler || !this.handler.body) {
      throw new CanonicalNativePlanError(`Native-plan lowering failed for ${this.metadata.file}.`, this.diagnostics);
    }
    const body = this.statementList(this.handler.body.statements, new Map(), ['entry', 'body'], 0);
    if (this.callableSource && this.loweredCallableSites.size !== this.callableSource.sites.filter(site => !site.managed).length) this.fail(this.handler,
      contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.PLAN_INVALID, 'Every admitted callable source site must be lowered exactly once.');
    for (const callee of this.callableSource?.callees || []) {
      for (const record of callee.plan.binaryResources?.records || []) this.usedResources.add(record.id);
    }
    this.reconcile();
    if (this.diagnostics.length > 0) throw new CanonicalNativePlanError(`Native-plan lowering failed for ${this.metadata.file}.`, this.diagnostics);

    const continuations = this.packageApplication ? this.packageApplication.continuations : (this.metadata.continuationSites || []).map((site, index) => Object.freeze({
      id: String(site.id),
      ...(this.effects.find(effect => effect.continuationId === site.id)?.helperId ? { helperId: this.effects.find(effect => effect.continuationId === site.id).helperId } : {}),
      kind: String(site.kind),
      effectIds: Object.freeze(site.effectIds.map(String)),
      stateIndex: index + 1,
      statementPath: this.continuationOccurrences.get(String(site.id)),
      source: Object.freeze({ file: this.metadata.file, ...(cloneJson(site.position) || {}) }),
      routeStableId: site.routeStableId ? String(site.routeStableId) : undefined,
      routeRuntimeId: Number.isInteger(site.routeRuntimeId) ? site.routeRuntimeId : undefined,
      routeMethod: site.routeMethod ? String(site.routeMethod) : undefined,
      routePath: site.routePath ? String(site.routePath) : undefined,
      routerEntryStableId: site.routerEntryStableId ? String(site.routerEntryStableId) : undefined,
      routerEntryKind: site.routerEntryKind ? String(site.routerEntryKind) : undefined,
      routerEntryIndex: Number.isInteger(site.routerEntryIndex) ? site.routerEntryIndex : undefined,
      routerEntryPath: site.routerEntryPath ? String(site.routerEntryPath) : undefined,
      applicationEntryStableId: site.applicationEntryStableId ? String(site.applicationEntryStableId) : undefined,
      applicationEntryKind: site.applicationEntryKind ? String(site.applicationEntryKind) : undefined,
      applicationEntryPlane: site.applicationEntryPlane ? String(site.applicationEntryPlane) : undefined,
      applicationEntryIndex: Number.isInteger(site.applicationEntryIndex) ? site.applicationEntryIndex : undefined,
      eventStableId: site.eventStableId ? String(site.eventStableId) : undefined,
      eventRuntimeId: Number.isInteger(site.eventRuntimeId) ? site.eventRuntimeId : undefined,
      eventType: site.eventType ? String(site.eventType) : undefined,
      eventSchemaId: site.eventSchemaId !== undefined ? site.eventSchemaId : undefined
    }));
    if (this.packageApplication) this.effects = [...this.packageApplication.effects];
    const states = [Object.freeze({ id: 'entry', kind: 'entry', stateIndex: 0 })]
      .concat(continuations.map((site) => Object.freeze({ id: site.id, kind: 'continuation', continuationKind: site.kind, effectIds: site.effectIds, stateIndex: site.stateIndex })));
    this.summary = summarizeNativePlan(body, this.locals, this.effects, continuations, this.handlers);
    const hasInboundEvents = Number(this.metadata.events && this.metadata.events.count || 0) > 0;

    let unsigned = {
      version: contract.CANONICAL_NATIVE_PLAN_VERSION,
      ...(this.callableSource ? { callables: Object.freeze(this.callableSource.callees.map(callee => callee.plan)) } : {}),
      ...(this.numericWorkspaces.length ? { numericWorkspaces: Object.freeze(this.numericWorkspaces) } : {}),
      ...(this.resources && this.usedResources.size ? { binaryResources: require('@pulse-compute/wasm-contracts/resources/embedded').selectResourceCatalogue(this.resources, [...this.usedResources]) } : {}),
      compilerVersion: CANONICAL_NATIVE_PLAN_COMPILER_VERSION,
      hashAlgorithm: contract.CANONICAL_NATIVE_PLAN_HASH_ALGORITHM,
      canonical: Object.freeze({
        programVersion: this.metadata.version,
        compilerVersion: this.metadata.compilerVersion,
        runtimeProtocolVersion: this.metadata.runtimeProtocolVersion
      }),
      source: Object.freeze({
        file: this.metadata.file,
        sourceHash: this.metadata.sourceHash,
        projectSourceHash: this.metadata.projectSourceHash
      }),
      ownership: Object.freeze({
        version: contract.CANONICAL_NATIVE_PLAN_OWNERSHIP_VERSION,
        providerNeutral: true,
        provider: null,
        providerSpecificUserland: false,
        providerSdkUserland: false,
        javascriptRuntime: false,
        promiseSemantics: false,
        asyncify: false
      }),
      logging: Object.freeze({
        contractVersion: loggingContract.LOGGING_CONTRACT_VERSION,
        reporting: this.reporting,
        enabledStatements: this.enabledLogCount,
        prunedStatements: this.prunedLogCount,
        abi: loggingContract.PULSE_LOG_ABI
      }),
      routing: this.metadata.router ? deepFreeze(cloneJson(this.metadata.router)) : undefined,
      ...(this.metadata.application ? { application: deepFreeze(cloneJson(this.metadata.application)) } : {}),
      ...(this.metadata.applicationEntries ? { applicationEntries: deepFreeze(cloneJson(this.metadata.applicationEntries)) } : {}),
      ...(hasInboundEvents ? { events: deepFreeze(cloneJson(this.metadata.events)) } : {}),
      ...(this.metadata.json ? { json: deepFreeze(cloneJson({
        ...this.metadata.json,
        parser: this.metadata.json.genericParserRequired ? 'host-generic-json' : 'schema-specialized',
        parserOwnership: this.metadata.json.genericParserRequired ? 'pulse-host-capability' : 'compiled-schema-codec',
        inclusion: this.metadata.json.genericParserRequired ? 'reachable-schema-less-call' : 'schema-bound-only',
        costClass: this.metadata.json.genericParserRequired ? 'dynamic-host' : 'specialized',
        limits: {
          maxBytes: Number(this.metadata.json.maxBytes || 65536),
          maxDepth: null,
          depthBounded: false
        }
      })) } : {}),
      ...((this.metadata.capabilities || []).some((capability) => String(capability).startsWith('state.')) ? {
        requestState: hasInboundEvents
          ? Object.freeze({ enabled: true, representation: 'guest-string-map', reset: 'invocation-start', persistence: 'invocation-only' })
          : Object.freeze({ enabled: true, representation: 'guest-string-map', reset: 'pulse-start', persistence: 'request-only' })
      } : {}),
      entry: Object.freeze({
        kind: hasInboundEvents ? 'application' : (this.metadata.router ? 'router' : 'handler'),
        name: String(this.metadata.handler || 'default'),
        contextParameter: this.ctxName,
        body: Object.freeze(body)
      }),
      locals: Object.freeze(this.locals),
      handlers: Object.freeze(this.handlers),
      ...(this.helpers.length ? { helpers: Object.freeze(this.helpers) } : {}),
      effects: Object.freeze(this.effects),
      continuations: Object.freeze(continuations),
      states: Object.freeze(states),
      // A disabled log statement drops its entire expression before lowering.
      // Do not require metadata imports for reads that disappeared with it.
      capabilities: Object.freeze([...new Set([...(this.metadata.capabilities || []), ...(this.packageApplication?.capabilities || [])])]
        .filter(id => !contract.FASTLY_METADATA_CAPABILITIES.includes(id) || this.metadataReads.has(id)).map(String).sort()),
      schemas: Object.freeze({
        sourceHash: this.metadata.schemaSourceHash,
        ids: Object.freeze([...(this.metadata.schemaIds || [])].map(String)),
        responseCaseIds: Object.freeze([...(this.metadata.responseCaseIds || [])].map(String)),
        registryHash: this.metadata.schemaRegistryHash,
        codecTableHash: this.metadata.schemaCodecTableHash,
        fullCodecRealization: this.metadata.schemaFullCodecRealization === true,
        registry: deepFreeze(cloneJson(this.metadata.schemaRegistry || {})),
        references: deepFreeze(cloneJson(this.metadata.schemaReferences || []))
      }),
      ...(this.compiled.cryptoRealizationPlan && this.compiled.cryptoRealizationPlan.target === 'native' ? {
        crypto: deepFreeze(cloneJson(this.compiled.cryptoRealizationPlan))
      } : {}),
      packages: Object.freeze({ effects: deepFreeze(cloneJson(this.metadata.packageEffects || [])),
        ...(this.packageApplication ? { application: this.packageApplication } : {}) }),
      summary: Object.freeze({ ...this.summary })
    };
    if (this.options.sharedStages !== false) unsigned = lowerSharedStages(unsigned);
    unsigned.summary = summarizeNativePlan(unsigned.entry.body, unsigned.locals, unsigned.effects, continuations, [...unsigned.handlers, ...(unsigned.stages || []), ...(unsigned.helpers || [])]);
    if (this.options.callableBoundary) unsigned = require('./callable-plan').attachCallableBoundary(unsigned, this.options.callableBoundary);
    const planHash = stableHash(stableStringify(unsigned));
    const plan = deepFreeze({ ...unsigned, planHash });
    assertCanonicalNativePlan(plan);
    return plan;
  }
}

function walkExpression(expression, visit) {
  if (!expression || typeof expression !== 'object') return;
  visit(expression);
  switch (expression.kind) {
    case 'callable-call':
      walkExpression(expression.argument, visit);
      break;
    case 'workspace-write':
      walkExpression(expression.value, visit);
    case 'workspace-read':
    case 'resource-read':
      if (expression.offset) walkExpression(expression.offset, visit);
      if (expression.length) walkExpression(expression.length, visit);
      break;
    case 'array':
      for (const item of expression.items || []) walkExpression(item, visit);
      break;
    case 'object':
      for (const entry of expression.entries || []) {
        if (entry.kind === 'spread') walkExpression(entry.value, visit);
        else {
          if (entry.key && entry.key.kind === 'computed') walkExpression(entry.key.value, visit);
          walkExpression(entry.value, visit);
        }
      }
      break;
    case 'template':
      for (const part of expression.parts || []) if (part.kind === 'value') walkExpression(part.value, visit);
      break;
    case 'binary':
      walkExpression(expression.left, visit);
      walkExpression(expression.right, visit);
      break;
    case 'unary':
      walkExpression(expression.value, visit);
      break;
    case 'conditional':
      walkExpression(expression.test, visit);
      walkExpression(expression.whenTrue, visit);
      walkExpression(expression.whenFalse, visit);
      break;
    case 'property':
      walkExpression(expression.object, visit);
      break;
    case 'element':
      walkExpression(expression.object, visit);
      walkExpression(expression.index, visit);
      break;
    case 'pure-helper-call':
    case 'intrinsic':
      for (const argument of expression.arguments || []) walkExpression(argument, visit);
      break;
    case 'method-call':
      walkExpression(expression.receiver, visit);
      for (const argument of expression.arguments || []) walkExpression(argument, visit);
      break;
    case 'assignment':
      walkExpression(expression.target, visit);
      walkExpression(expression.value, visit);
      break;
    case 'update':
      walkExpression(expression.target, visit);
      break;
    case 'spread':
      walkExpression(expression.value, visit);
      break;
    default:
      break;
  }
}

function walkStatements(statements, visitor) {
  for (const statement of statements || []) {
    visitor(statement);
    if (statement.kind === 'helper-call') for (const arg of statement.arguments || []) walkExpression(arg, visitor.expression);
    else if (statement.kind === 'effect-collection') walkExpression(statement.input, visitor.expression);
    else if (statement.kind === 'local') walkExpression(statement.value, visitor.expression);
    else if (statement.kind === 'if') {
      walkExpression(statement.test, visitor.expression);
      walkStatements(statement.then, visitor);
      walkStatements(statement.else, visitor);
    } else if (statement.kind === 'pure-loop' || statement.kind === 'read-loop') {
      if (statement.kind === 'read-loop') {
        walkExpression(statement.initial, visitor.expression);
        walkExpression(statement.increment, visitor.expression);
      }
      walkExpression(statement.test, visitor.expression);
      walkStatements(statement.body, visitor);
    } else if (statement.kind === 'return') walkExpression(statement.value, visitor.expression);
    else if (statement.kind === 'expression') walkExpression(statement.expression, visitor.expression);
  }
}

function countExpression(expression) {
  let count = 0;
  walkExpression(expression, () => { count += 1; });
  return count;
}

function summarizeNativePlan(body, locals, effects, continuations, handlers = []) {
  const summary = {
    statementCount: 0,
    expressionCount: 0,
    localCount: locals.length,
    branchCount: 0,
    returnCount: 0,
    effectCount: effects.length,
    effectGroupCount: 0,
    continuationCount: continuations.length,
    maxStatementDepth: 0
  };

  function visitStatements(statements, depth) {
    for (const statement of statements || []) {
      summary.statementCount += 1;
      summary.maxStatementDepth = Math.max(summary.maxStatementDepth, depth);
      if (statement.kind === 'local') summary.expressionCount += countExpression(statement.value);
      else if (statement.kind === 'if') {
        summary.branchCount += 1;
        summary.expressionCount += countExpression(statement.test);
        visitStatements(statement.then, depth + 1);
        visitStatements(statement.else, depth + 1);
      } else if (statement.kind === 'pure-loop' || statement.kind === 'read-loop') {
        if (statement.kind === 'read-loop') summary.expressionCount += countExpression(statement.initial) + countExpression(statement.increment);
        summary.expressionCount += countExpression(statement.test);
        visitStatements(statement.body, depth + 1);
      } else if (statement.kind === 'return') {
        summary.returnCount += 1;
        summary.expressionCount += countExpression(statement.value);
      } else if (statement.kind === 'helper-call') {
        for (const arg of statement.arguments || []) summary.expressionCount += countExpression(arg);
      } else if (statement.kind === 'expression') {
        summary.expressionCount += countExpression(statement.expression);
      } else if (statement.kind === 'effect') {
        if (statement.result && statement.result.mode === 'return') summary.returnCount += 1;
      } else if (['effect-group', 'effect-collection'].includes(statement.kind)) {
        summary.effectGroupCount += 1;
      }
    }
  }

  visitStatements(body, 0);
  for (const handler of handlers) visitStatements(handler.body, 0);
  for (const effect of effects) {
    for (const input of effect.inputs || []) summary.expressionCount += countExpression(input.value);
    const decoder = effect.result && effect.result.decoder;
    for (const argument of (decoder && decoder.arguments) || []) summary.expressionCount += countExpression(argument);
  }
  return summary;
}

// Normalize the callable shape expected by walkStatements without exposing mutable visitor state.
function validateExpression(expression, fail, localIds, detail = {}) {
  walkExpression(expression, (node) => {
    if (!contract.CANONICAL_NATIVE_EXPRESSION_KINDS.includes(node.kind)) fail('expression kind is unknown', { ...detail, kind: node.kind });
    if (node.kind === 'local' && !localIds.has(node.id)) fail('expression references unknown local', { ...detail, localId: node.id });
    if (node.kind === 'intrinsic' && !contract.CANONICAL_NATIVE_INTRINSICS.includes(node.name)) fail('intrinsic is unknown', { ...detail, intrinsic: node.name });
  });
}

function validateResult(result, fail, localIds, detail = {}) {
  if (!result || !contract.CANONICAL_NATIVE_RESULT_MODES.includes(result.mode)) {
    fail('effect result mode is unknown', { ...detail, mode: result && result.mode });
    return;
  }
  if (result.localId && !localIds.has(result.localId)) fail('effect result references unknown local', { ...detail, localId: result.localId });
  if (result.decoder) {
    if (!['json', 'text', 'jsonWithStatus'].includes(result.decoder.kind)) fail('effect result decoder is unknown', { ...detail, decoder: result.decoder.kind });
    for (const argument of result.decoder.arguments || []) validateExpression(argument, fail, localIds, detail);
  }
}

function validateResourceReads(plan, fail) {
  if (plan.binaryResources) {
    try { require('@pulse-compute/wasm-contracts/resources/embedded').validateResourceCatalogue(plan.binaryResources); }
    catch { fail('resource catalogue integrity is invalid'); }
  }
  const resourceVisitor = () => {};
  resourceVisitor.expression = node => {
    if (node.kind !== 'resource-read') return;
    const utf8 = node.operation === 'readUtf8';
    if (node.version !== (utf8 ? 'pulse.binary-resource-utf8.v1' : 'pulse.binary-resource-read.v1') || node.valueKind !== (utf8 ? 'string' : 'number')
      || !(Array.isArray(plan.binaryResources?.records) && plan.binaryResources.records.some(record => record.id === node.resourceId))
      || !['byteLength', 'readU8', 'readU32LE', 'readF32LE', 'readUtf8'].includes(node.operation)
      || (utf8 ? !node.length : node.length !== undefined)
      || (node.operation === 'byteLength' ? node.offset !== undefined : !node.offset)) fail('resource read contract is invalid');
  };
  for (const body of [plan.entry?.body, ...(plan.handlers || []).map(x => x.body), ...(plan.helpers || []).map(x => x.body), ...(plan.stages || []).map(x => x.body)]) walkStatements(body, resourceVisitor);
  for (const effect of plan.effects || []) {
    for (const input of effect.inputs || []) walkExpression(input.value, resourceVisitor.expression);
    for (const argument of effect.result?.decoder?.arguments || []) walkExpression(argument, resourceVisitor.expression);
  }
}

function validatePlanTree(plan, fail, localIds, effectIds, continuationIds) {
  const effects = new Map((plan.effects || []).map(effect => [effect.id, effect]));
  const helpers = new Map((plan.helpers || []).map(helper => [helper.id, helper]));
  function validateHelperLoopProduct(helper, callerProduct, label) {
    // A synchronous call does not reset the enclosing loop's work bound.
    const check = (body, product) => {
      for (const statement of body || []) {
        if (statement.kind === 'pure-loop') {
          const nested = product * Math.max(1, statement.maxIterations);
          if (!Number.isSafeInteger(nested) || nested > contract.CANONICAL_PURE_LOOP_LIMITS.maxNestedIterations) fail(`${label} exceeds the combined iteration bound`);
          check(statement.body, nested);
        } else if (statement.kind === 'if') {
          check(statement.then, product); check(statement.else, product);
        }
      }
    };
    check(helper.body, callerProduct);
  }
  function validateReadHelper(id, callerProduct) {
    const helper = helpers.get(id);
    if (!helper) { fail('read loop helper is unknown'); return; }
    validateHelperLoopProduct(helper, callerProduct, 'read loop helper');
    let sites = 0;
    const visit = statement => {
      if (['read-loop', 'helper-call', 'handler-call', 'stage-call', 'effect-group', 'effect-collection'].includes(statement.kind)) fail('read loop helper cannot nest effect loops, calls or groups');
      if (statement.kind === 'effect') {
        const effect = effects.get(statement.effectId); sites++;
        if (!effect || !contract.CANONICAL_READ_LOOP_CONTRACT.effectKinds.includes(effect.kind)) fail('read loop helper effect kind is not admitted');
        for (const input of effect?.inputs || []) checkReadExpression(input.value, new Set(), true);
      }
    };
    visit.expression = expression => checkReadExpression(expression, new Set());
    walkStatements(helper.body, visit);
    if (!sites) fail('read loop helper requires a sequential read effect site');
  }
  function validatePureLoopCalls(expression, counters, product, header = false) {
    walkExpression(expression, node => {
      if (node.kind !== 'pure-helper-call') return;
      if (!counters.size) {
        if (node.loopContract !== undefined) fail('pure loop call contract requires an enclosing loop');
        return;
      }
      if (header || node.loopContract !== contract.CANONICAL_NATIVE_PURE_LOOP_CALL_VERSION) fail('pure loop call contract or placement is invalid');
      const helper = helpers.get(node.helperId);
      if (helper?.version !== contract.CANONICAL_NATIVE_PURE_HELPER_VERSION) { fail('pure loop call requires a pure helper'); return; }
      for (const argument of node.arguments || []) walkExpression(argument, child => {
        if (['assignment', 'update', 'workspace-write', 'workspace-init'].includes(child.kind)) fail('pure loop call inputs must be read-only');
      });
      validateHelperLoopProduct(helper, product, 'pure loop helper');
    });
  }
  function validateLoops(statements, counters = new Set(), product = 1, mode = 'outside', pureHelper = false) {
    for (const statement of statements || []) {
      if (statement.kind === 'pure-loop' || statement.kind === 'read-loop') {
        const readLoop = statement.kind === 'read-loop';
        const label = readLoop ? 'read loop' : 'pure loop';
        const limit = statement.maxIterations;
        if (!localIds.has(statement.localId) || counters.has(statement.localId)) fail(`${label} requires its own local counter`);
        if (!Number.isInteger(limit) || limit < 0 || limit > (readLoop ? contract.CANONICAL_READ_LOOP_CONTRACT.maxIterations : contract.CANONICAL_PURE_LOOP_LIMITS.maxIterations)
          || product * Math.max(1, limit) > contract.CANONICAL_PURE_LOOP_LIMITS.maxNestedIterations) fail(`${label} iteration bound is invalid`);
        if (readLoop) {
          if (counters.size) fail('read loops cannot nest inside another loop');
          if (statement.version !== contract.CANONICAL_READ_LOOP_CONTRACT.version) fail('read loop contract version is invalid');
          if (statement.initial?.kind !== 'literal' || statement.initial.value !== 0) fail('read loop must initialize its counter to zero');
          const step = statement.increment;
          if (step?.target?.kind !== 'local' || step.target.id !== statement.localId
            || !(step.kind === 'update' && step.operator === '++'
              || step.kind === 'assignment' && step.operator === '+=' && step.value?.kind === 'literal' && step.value.value === 1)) fail('read loop increment must advance its own counter by one');
        }
        let bound = statement.test;
        while (bound && bound.kind === 'binary' && bound.operator === '&&') bound = bound.left;
        if (!bound || bound.kind !== 'binary' || bound.operator !== '<' || bound.left?.kind !== 'local' || bound.left.id !== statement.localId
          || bound.right?.kind !== 'literal' || bound.right.value !== limit) fail(`${label} test must start with its declared literal cap`);
        const active = new Set([...counters, statement.localId]);
        checkPureExpression(statement.test, active, true);
        validatePureLoopCalls(statement.test, active, product, true);
        validatePureLoopCalls(statement.initial, active, product, true);
        validatePureLoopCalls(statement.increment, active, product, true);
        if (!Array.isArray(statement.body)) { fail(`${label} body must be an array`); continue; }
        if (readLoop) {
          let sites = 0;
          const countSites = item => { if (item.kind === 'effect' || item.kind === 'helper-call') sites += 1; };
          countSites.expression = () => {};
          walkStatements(statement.body, countSites);
          if (!sites) fail('read loop requires a sequential effect site');
        }
        validateLoops(statement.body, active, product * Math.max(1, limit), readLoop ? 'read' : 'pure', pureHelper);
      } else {
        validatePureLoopCalls(statement.value || statement.expression || statement.test, counters, product);
        if (mode === 'pure' && !(pureHelper && statement.kind === 'return') && !['local', 'expression', 'if', 'break', 'continue'].includes(statement.kind)) fail('pure loop contains a non-value statement', { kind: statement.kind });
        if (mode === 'read' && !['local', 'expression', 'if', 'break', 'continue', 'return', 'effect', 'helper-call'].includes(statement.kind)) fail('read loop contains an unsupported statement', { kind: statement.kind });
        if (statement.kind === 'helper-call') {
          if (mode === 'read') {
            if (statement.loopContract !== contract.CANONICAL_READ_LOOP_CONTRACT.helperCallVersion) fail('read loop helper contract version is invalid');
            if (counters.has(statement.localId)) fail('read loop helper result cannot replace the counter');
            for (const argument of statement.arguments || []) checkReadExpression(argument, counters, true);
            validateReadHelper(statement.helperId, product);
          } else if (statement.loopContract !== undefined) fail('loop helper contract requires an enclosing read loop');
        }
        if (!counters.size && ['break', 'continue'].includes(statement.kind)) fail('loop transfer outside a loop');
        if (counters.size) {
          if (statement.kind === 'local' && counters.has(statement.localId)) fail('pure loop counter cannot be rebound');
          if (mode === 'pure') checkPureExpression(statement.value || statement.expression || statement.test, counters);
          else checkReadExpression(statement.value || statement.expression || statement.test, counters);
        }
        if (mode === 'read' && statement.kind === 'effect') {
          const effect = effects.get(statement.effectId);
          if (!effect || !contract.CANONICAL_READ_LOOP_CONTRACT.effectKinds.includes(effect.kind)) fail('read loop effect kind is not admitted');
          for (const result of [statement.result, effect?.result]) {
            if (!['bind', 'discard'].includes(result?.mode) || counters.has(result?.localId)) fail('read loop effect result cannot replace the counter or return an effect');
          }
          for (const input of effect?.inputs || []) checkReadExpression(input.value, counters, true);
        }
        if (statement.kind === 'if') {
          validateLoops(statement.then, counters, product, mode, pureHelper);
          validateLoops(statement.else, counters, product, mode, pureHelper);
        }
      }
    }
  }
  function checkPureExpression(expression, counters, test = false) {
    walkExpression(expression, node => {
      if (node.kind === 'workspace-init' || test && node.kind === 'workspace-write' || node.kind === 'intrinsic' || node.kind === 'context-read' || (node.kind === 'method-call' && (node.method !== 'string.trim' || node.arguments?.length))) fail('pure loop contains a non-value call or context read');
      if (['assignment', 'update'].includes(node.kind) && (test || (node.target?.kind === 'local' && counters.has(node.target.id)))) fail('pure loop test or counter mutation is invalid');
    });
  }
  function checkReadExpression(expression, counters, readonly = false) {
    walkExpression(expression, node => {
      if (node.kind === 'context-read' || node.kind === 'intrinsic' && !contract.CANONICAL_READ_LOOP_CONTRACT.valueIntrinsics.includes(node.name)
        || node.kind === 'method-call' && (node.method !== 'string.trim' || node.arguments?.length)) fail('read loop contains an unsupported value operation');
      if (['assignment', 'update', 'workspace-write'].includes(node.kind) && (readonly || node.target?.kind === 'local' && counters.has(node.target.id))) fail('read loop counter or effect input mutation is invalid');
    });
  }
  for (const body of [plan.entry && plan.entry.body, ...[...(plan.handlers || []), ...(plan.stages || [])].map(handler => handler.body)]) validateLoops(body);
  for (const helper of plan.helpers || []) validateLoops(helper.body, new Set(), 1, 'outside', helper.version === contract.CANONICAL_NATIVE_PURE_HELPER_VERSION);
  const visitor = (statement) => {
    if (!contract.CANONICAL_NATIVE_STATEMENT_KINDS.includes(statement.kind)) fail('statement kind is unknown', { kind: statement.kind });
    if (statement.kind === 'local' && !localIds.has(statement.localId)) fail('local statement references unknown local', { localId: statement.localId });
    if (statement.kind === 'effect') {
      if (!effectIds.has(statement.effectId)) fail('effect statement references unknown effect', { effectId: statement.effectId });
      if (!continuationIds.has(statement.continuationId)) fail('effect statement references unknown continuation', { continuationId: statement.continuationId });
      validateResult(statement.result, fail, localIds, { effectId: statement.effectId });
    }
    if (statement.kind === 'effect-collection') {
      const continuation = plan.continuations.find(c => c.id === statement.continuationId);
      if (statement.version !== 'pulse.effect-collection.v1' || !Number.isInteger(statement.max) || statement.max < 1 || statement.max > 32
        || statement.effectIds?.length !== statement.max || new Set(statement.effectIds).size !== statement.max
        || statement.results?.length !== statement.max || !localIds.has(statement.localId)
        || continuation?.kind !== 'effect-collection-v1' || stableStringify(continuation.effectIds) !== stableStringify(statement.effectIds)) fail('invalid collection slot bank');
      const safeInput = node => node?.kind === 'local' || node?.kind === 'property' && safeInput(node.object);
      if (!safeInput(statement.input)) fail('collection input must be a local array path');
    }
    if (['effect-group', 'effect-collection'].includes(statement.kind)) {
      if (!continuationIds.has(statement.continuationId)) fail('effect group references unknown continuation', { continuationId: statement.continuationId });
      for (const effectId of statement.effectIds || []) if (!effectIds.has(effectId)) fail('effect group references unknown effect', { effectId });
      for (const result of statement.results || []) if (!localIds.has(result.localId)) fail('effect group result references unknown local', { localId: result.localId });
    }
  };
  visitor.expression = (expression) => validateExpression(expression, fail, localIds);
  walkStatements(plan.entry && plan.entry.body, visitor);
  for (const handler of [...(plan.handlers || []), ...(plan.stages || []), ...(plan.helpers || [])]) walkStatements(handler.body, visitor);
}

function validateHandlerBodies(plan, fail) {
  const handlers = new Map();
  const stages = new Set([...(plan.stages || []), ...(plan.helpers || [])].map(stage => stage.id));
  const entries = new Map((plan.routing?.entries || []).map(entry => [entry.stableId, entry]));
  const locals = Array.isArray(plan.locals) ? plan.locals : [];
  const localsByOwner = new Map();
  for (const local of locals) {
    if (!localsByOwner.has(local.scopeId)) localsByOwner.set(local.scopeId, []);
    localsByOwner.get(local.scopeId).push(local);
  }
  const effects = new Map((plan.effects || []).map(effect => [effect.id, effect]));
  const calls = new Map();
  for (const handler of plan.handlers || []) {
    const entry = handler && entries.get(handler.id);
    if (!handler || handlers.has(handler.id) || handler.version !== contract.CANONICAL_NATIVE_HANDLER_BODY_VERSION
      || handler.family !== 'terminal-route' || entry?.kind !== 'route' || entry.nativeBody?.version !== 'pulse.router-native-body.v1'
      || handler.handlerId !== entry.handlerId || !Array.isArray(handler.body)
      || stableStringify(handler.source) !== stableStringify(entry.nativeBody.source)) {
      fail('private handler body must have a unique terminal route identity and original source');
      continue;
    }
    handlers.set(handler.id, handler);
    const owned = localsByOwner.get(handler.id) || [];
    if (stableStringify(handler.localIds) !== stableStringify(owned.map(local => local.id))) fail('private handler local namespace mismatch', { handlerId: handler.id });
    if (owned.some(local => local.routerEntryStableId !== handler.id)) fail('private handler local ownership mismatch', { handlerId: handler.id });
  }
  for (const local of locals) {
    if (local.scopeId !== 'entry' && !handlers.has(local.scopeId) && !stages.has(local.scopeId)) fail('local requires an existing lexical owner', { localId: local.id });
    if (local.scopeId === 'entry' && local.routerEntryStableId !== undefined) fail('dispatcher local cannot claim private handler ownership', { localId: local.id });
  }
  function validateBody(body, owner) {
    const owned = new Set((localsByOwner.get(owner) || []).map(local => local.id));
    const checkEffect = id => {
      const effect = effects.get(id);
      if (owner !== 'entry' && effect?.routerEntryStableId !== owner) fail('private handler effect ownership mismatch', { effectId: id, owner });
      for (const input of effect?.inputs || []) walkExpression(input.value, visitor.expression);
      for (const arg of effect?.result?.decoder?.arguments || []) walkExpression(arg, visitor.expression);
      if (effect?.result?.localId && !owned.has(effect.result.localId)) fail('effect result crosses a lexical boundary', { effectId: id });
    };
    const visitor = statement => {
      if (statement.localId && !owned.has(statement.localId)) fail('statement crosses a lexical boundary', { localId: statement.localId });
      if (statement.kind === 'stage-call' && owner !== 'entry') fail('stage calls cannot nest inside private handlers');
      if (statement.kind === 'handler-call') {
        if (owner !== 'entry' || !handlers.has(statement.handlerId)) fail('private handler call must originate in the dispatcher and select an existing body');
        calls.set(statement.handlerId, (calls.get(statement.handlerId) || 0) + 1);
      }
      if (statement.kind === 'effect') checkEffect(statement.effectId);
      if (['effect-group', 'effect-collection'].includes(statement.kind)) for (const id of statement.effectIds || []) checkEffect(id);
    };
    visitor.expression = expression => {
      if (expression.kind === 'local' && !owned.has(expression.id)) fail('expression crosses a lexical boundary', { localId: expression.id, owner });
    };
    walkStatements(body, visitor);
  }
  validateBody(plan.entry?.body, 'entry');
  for (const handler of handlers.values()) {
    validateBody(handler.body, handler.id);
    if (calls.get(handler.id) !== 1) fail('private handler requires exactly one static call', { handlerId: handler.id });
  }
  for (const continuation of plan.continuations || []) {
    for (const effectId of continuation.effectIds || []) {
      if (effects.get(effectId)?.routerEntryStableId !== continuation.routerEntryStableId) fail('continuation must resume in its effect owner', { effectId });
    }
  }
}

function assertCanonicalNativePlan(plan) {
  const errors = [];
  const fail = (message, detail = {}) => errors.push(Object.freeze({ message, detail: Object.freeze({ ...detail }) }));
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) fail('plan must be an object');
  else {
    if (plan.version !== contract.CANONICAL_NATIVE_PLAN_VERSION) fail('plan version mismatch', { actual: plan.version });
    if (plan.compilerVersion !== CANONICAL_NATIVE_PLAN_COMPILER_VERSION) fail('plan compiler version mismatch', { actual: plan.compilerVersion });
    if (plan.hashAlgorithm !== contract.CANONICAL_NATIVE_PLAN_HASH_ALGORITHM) fail('plan hash algorithm mismatch', { actual: plan.hashAlgorithm });
    if (!plan.ownership || plan.ownership.providerNeutral !== true || plan.ownership.provider !== null) fail('plan must remain provider-neutral');
    if (plan.ownership && (plan.ownership.javascriptRuntime || plan.ownership.promiseSemantics || plan.ownership.asyncify)) fail('plan must not claim JavaScript runtime, Promise, or Asyncify semantics');
    if (!plan.entry || !['handler', 'router', 'application'].includes(plan.entry.kind) || !Array.isArray(plan.entry.body)) fail('plan must contain a handler, router, or application entry body');
    if (plan.events !== undefined) {
      if (
        !plan.events
        || !plan.events.abi
        || plan.events.abi.version !== eventContract.EVENT_NATIVE_ABI_EXTENSION_VERSION
        || plan.events.abi.abiVersion !== eventContract.EVENT_NATIVE_ABI_EXTENSION.abiVersion
        || !plan.events.catalog
      ) {
        fail('plan event ABI metadata is invalid', { events: plan.events });
      } else {
        try {
          const normalizedCatalog = eventContract.normalizeEventCatalog({
            version: plan.events.catalog.version,
            contractId: plan.events.catalog.contractId,
            events: plan.events.catalog.events
          });
          if (stableStringify(normalizedCatalog) !== stableStringify(plan.events.catalog)) {
            fail('plan event catalog is not canonical', { catalogHash: plan.events.catalog.catalogHash });
          }
        } catch (error) {
          fail('plan event catalog is invalid', { code: error && error.code, message: error && error.message });
        }
      }
      if (plan.entry && plan.entry.kind !== 'application') fail('event-reachable plans require an application entry body');
      if (!Array.isArray(plan.applicationEntries) || !plan.applicationEntries.some((entry) => entry && entry.plane === 'event')) {
        fail('event-reachable plans require plane-neutral application entry metadata');
      }
    }
    if (!Array.isArray(plan.locals)) fail('plan locals must be an array');
    if (!Array.isArray(plan.handlers)) fail('plan handlers must be an array');
    if (!Array.isArray(plan.effects)) fail('plan effects must be an array');
    if (!Array.isArray(plan.continuations)) fail('plan continuations must be an array');
    if (!Array.isArray(plan.states)) fail('plan states must be an array');
    if (plan.crypto !== undefined) {
      if (
        !plan.crypto
        || typeof plan.crypto !== 'object'
        || plan.crypto.version !== cryptoContract.CRYPTO_REALIZATION_PLAN_VERSION
        || plan.crypto.target !== 'native'
        || plan.crypto.automaticFallback !== false
        || !Array.isArray(plan.crypto.algorithms)
      ) {
        fail('plan crypto realization evidence is invalid', { crypto: plan.crypto });
      } else {
        const knownRealizations = new Map(
          cryptoContract.CRYPTO_REALIZATIONS.map((entry) => [`${entry.id}:${entry.algorithm}`, entry])
        );
        for (const entry of plan.crypto.algorithms) {
          const known = entry && knownRealizations.get(`${entry.realization}:${entry.algorithm}`);
          if (
            !known
            || known.algorithm !== entry.algorithm
            || known.kind !== entry.kind
            || known.implementation !== entry.implementation
            || !known.targets.includes('native')
            || entry.automaticFallback !== false
          ) {
            fail('plan crypto algorithm realization is invalid', {
              algorithm: entry && entry.algorithm,
              realization: entry && entry.realization,
              kind: entry && entry.kind,
              implementation: entry && entry.implementation
            });
          }
        }
        const unsignedCrypto = { ...plan.crypto };
        delete unsignedCrypto.planHash;
        const expectedCryptoHash = stableHash(stableStringify(unsignedCrypto));
        if (plan.crypto.planHash !== expectedCryptoHash) {
          fail('plan crypto realization hash mismatch', {
            expectedHash: expectedCryptoHash,
            actualHash: plan.crypto.planHash
          });
        }
      }
    }
    if (
      !plan.logging
      || plan.logging.contractVersion !== loggingContract.LOGGING_CONTRACT_VERSION
      || !plan.logging.reporting
      || plan.logging.reporting.version !== loggingContract.LOGGING_CONTRACT_VERSION
      || !Number.isInteger(plan.logging.enabledStatements)
      || !Number.isInteger(plan.logging.prunedStatements)
      || !plan.logging.abi
      || plan.logging.abi.signature !== loggingContract.PULSE_LOG_ABI.signature
    ) {
      fail('plan logging evidence is invalid', { logging: plan.logging });
    }

    if (plan.helpers !== undefined && !Array.isArray(plan.helpers)) {
      throw new CanonicalNativePlanError('Invalid helper table.', [diagnostic(undefined, undefined, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.PLAN_INVALID, 'helpers must be an array')]);
    }
    const unsigned = { ...plan };
    delete unsigned.planHash;
    const expectedHash = stableHash(stableStringify(unsigned));
    if (plan.planHash !== expectedHash) fail('plan hash mismatch', { expectedHash, actual: plan.planHash });

    const application = plan.packages && plan.packages.application;
    let packageCalls = 0;
    const packageVisitor = () => {};
    packageVisitor.expression = expression => { if (expression.kind === 'intrinsic' && expression.name === 'package.application') packageCalls++; };
    walkStatements(plan.entry && plan.entry.body, packageVisitor);
    for (const handler of plan.handlers || []) walkStatements(handler.body, packageVisitor);
    if (application) {
      const terminal = plan.entry?.body?.[0];
      if (application.version === 'pulse.package-native-application.v2' && (application.terminalFailure !== 'package-http-v1' || !application.requestLimits)) fail('package application v2 requires bounded HTTP completion');
      if (application.version === 'pulse.package-native-application.v1' && (application.terminalFailure !== undefined || application.requestLimits !== undefined)) fail('package HTTP completion requires application v2');
      if (application.terminalFailure !== undefined && application.terminalFailure !== 'package-http-v1') fail('unsupported package terminal failure contract');
      if (application.requestLimits !== undefined && (!application.requestLimits
        || Object.keys(application.requestLimits).some(key => !['maxDurationMs', 'maxRequestBytes'].includes(key))
        || !Number.isSafeInteger(application.requestLimits.maxDurationMs) || application.requestLimits.maxDurationMs < 1 || application.requestLimits.maxDurationMs > 30000
        || !Number.isSafeInteger(application.requestLimits.maxRequestBytes) || application.requestLimits.maxRequestBytes < 1 || application.requestLimits.maxRequestBytes > 1048576)) fail('invalid package request limits');
      if (!['pulse.package-native-application.v1', 'pulse.package-native-application.v2'].includes(application.version) || application.automaticFallback !== false
        || typeof application.contractId !== 'string' || !application.contractId
        || typeof application.package !== 'string' || !application.package
        || typeof application.intrinsic !== 'string' || !application.intrinsic
        || typeof application.source !== 'string' || stableHash(application.source) !== application.sourceHash
        || application.effectFailure !== 'package-completion'
        || stableStringify(application.effects) !== stableStringify(plan.effects)
        || stableStringify(application.continuations) !== stableStringify(plan.continuations)
        || packageCalls !== 1 || plan.entry.kind !== 'handler' || plan.entry.body.length !== 1
        || terminal.kind !== 'return' || terminal.value?.name !== 'package.application'
        || terminal.value.arguments?.length !== 0 || plan.handlers?.length !== 0) {
        fail('terminal package Native application does not match its source, entry, or effect plan');
      }
    } else if (packageCalls) fail('package application intrinsic requires a trusted Native source contribution');
    const locals = Array.isArray(plan.locals) ? plan.locals : [];
    const effects = Array.isArray(plan.effects) ? plan.effects : [];
    const continuations = Array.isArray(plan.continuations) ? plan.continuations : [];
    // Resolve only const initializer structure, never runtime values. A selector
    // hidden in an alias/spread cannot silently bypass literal shape admission.
    const initLocals = new Map();
    const initVisitor = statement => {
      if (statement.kind === 'local' && statement.declaration === 'const') initLocals.set(statement.localId, statement.value);
    };
    initVisitor.expression = () => {};
    walkStatements(plan.entry?.body, initVisitor);
    for (const body of [...(plan.handlers || []), ...(plan.helpers || []), ...(plan.stages || [])]) walkStatements(body.body, initVisitor);
    function hiddenErrors(value, seen = new Set(), name = 'errors') {
      if (!value) return false;
      if (value.kind === 'local') {
        if (seen.has(value.id)) return false;
        return hiddenErrors(initLocals.get(value.id), new Set([...seen, value.id]), name);
      }
      return value.kind === 'object' && value.entries.some(entry => entry.kind === 'spread'
        ? hiddenErrors(entry.value, seen, name)
        : (entry.key?.kind === 'literal' ? entry.key.value : entry.key?.value?.value) === name && !(name === 'timing' && entry.value?.kind === 'literal' && entry.value.value === false));
    }
    const localIds = new Set();
    for (const local of locals) {
      if (!local || typeof local !== 'object' || localIds.has(local.id)) fail('local IDs must be unique', { localId: local && local.id });
      else localIds.add(local.id);
      if (local && !contract.CANONICAL_NATIVE_VALUE_KINDS.includes(local.valueKind)) fail('local value kind is unknown', { localId: local.id, valueKind: local.valueKind });
    }

    const effectIds = new Set();
    let previousOrder = 0;
    for (const effect of effects) {
      if (!effect || typeof effect !== 'object' || effectIds.has(effect.id)) fail('effect IDs must be unique', { effectId: effect && effect.id });
      else effectIds.add(effect.id);
      if (effect && effect.order !== previousOrder + 1) fail('effect order must be contiguous and deterministic', { effectId: effect.id, expected: previousOrder + 1, actual: effect.order });
      if (effect && Number.isInteger(effect.order)) previousOrder = effect.order;
      const inputNames = new Set();
      for (const input of (effect && effect.inputs) || []) {
        if (!input || typeof input.name !== 'string' || inputNames.has(input.name)) fail('effect input names must be unique strings', { effectId: effect && effect.id, input: input && input.name });
        else inputNames.add(input.name);
        validateExpression(input && input.value, fail, localIds, { effectId: effect && effect.id, input: input && input.name });
      }
      if (effect) validateResult(effect.result, fail, localIds, { effectId: effect.id });
      if (effect?.kind === 'fetch') {
        const selector = effect.inputs?.find(input => input.name === 'fetchErrors')?.value;
        const init = effect.inputs?.find(input => input.name === 'init')?.value;
        const errors = init?.entries?.filter(entry => entry.key?.value === 'errors') || [];
        const selected = effect.fetchErrors === 'collect';
        if (effect.fetchErrors !== undefined && !selected || selected &&
          (selector?.kind !== 'literal' || selector.value !== 'collect' || errors.length !== 1
            || init.entries.some(entry => entry.kind !== 'property' || entry.key?.kind !== 'literal')
            || errors[0].value?.kind !== 'literal' || errors[0].value.value !== 'collect'
            || effect.result?.valueKind !== 'fetch-outcome-' + (effect.decoder || 'response'))
          || !selected && (selector || hiddenErrors(init))) fail('fetch outcome selector must match literal admission and result shape', { effectId: effect.id });
        const timed = effect.fetchTiming === true;
        const timingSelector = effect.inputs?.find(input => input.name === 'fetchTiming')?.value;
        const timing = init?.entries?.filter(entry => entry.key?.value === 'timing') || [];
        if (effect.fetchTiming !== undefined && !timed || timed && (timingSelector?.kind !== 'literal' || timingSelector.value !== true
          || timing.length !== 1 || timing[0].value?.kind !== 'literal' || timing[0].value.value !== true
          || init.entries.some(entry => entry.kind !== 'property' || entry.key?.kind !== 'literal')
          || effect.result?.valueKind !== 'fetch-outcome-' + (effect.decoder || 'response'))
          || !timed && (timingSelector || hiddenErrors(init, new Set(), 'timing'))) fail('fetch timing selector must match literal admission and result shape', { effectId: effect.id });
        const projectsStatus = effect.decoder === 'jsonWithStatus' || effect.result?.decoder?.kind === 'jsonWithStatus';
        if (projectsStatus) {
          const args = effect.result?.decoder?.arguments;
          if (args?.length !== 1 || args[0]?.kind !== 'literal' || typeof args[0].value !== 'string'
            || !plan.schemas?.registry?.schemas?.some(schema => schema.id === args[0].value)) {
            fail('jsonWithStatus requires one registered schema ID', { effectId: effect.id });
          }
        }
        if ((selected || timed || projectsStatus) && (effect.result?.decoder?.kind || null) !== (effect.decoder || null)) fail('fetch outcome projection differs from settlement', { effectId: effect.id });
      }
    }

    const continuationIds = new Set();
    for (const continuation of continuations) {
      if (!continuation || typeof continuation !== 'object' || continuationIds.has(continuation.id)) fail('continuation IDs must be unique', { continuationId: continuation && continuation.id });
      else continuationIds.add(continuation.id);
      for (const effectId of (continuation && continuation.effectIds) || []) if (!effectIds.has(effectId)) fail('continuation references unknown effect', { continuationId: continuation && continuation.id, effectId });
    }
    for (const effect of effects) {
      if (!continuationIds.has(effect.continuationId)) fail('effect references unknown continuation', { effectId: effect.id, continuationId: effect.continuationId });
    }

    if (plan.entry && Array.isArray(plan.entry.body)) validatePlanTree(plan, fail, localIds, effectIds, continuationIds);
    if (Array.isArray(plan.handlers)) validateHandlerBodies(plan, fail);
    validateSharedStages(plan, fail, walkStatements, walkExpression, stableStringify);
    validateResourceReads(plan, fail);
    require('./numeric-workspace-plan').validateNumericWorkspaces(plan, fail, walkExpression);
    require("./source-helper-plan").validateHelpers(plan, fail, walkStatements, walkExpression);
    require('./callable-plan.js').validateCallables(plan, fail, walkStatements, assertCanonicalNativePlan);

    const states = Array.isArray(plan.states) ? plan.states : [];
    if (states.length !== continuations.length + 1) fail('state table must contain entry plus one state per continuation', { expected: continuations.length + 1, actual: states.length });
    if (states[0] && (states[0].id !== 'entry' || states[0].kind !== 'entry' || states[0].stateIndex !== 0)) fail('state zero must be the entry state');
    for (let index = 0; index < continuations.length; index += 1) {
      const continuation = continuations[index];
      const state = states[index + 1];
      if (!state || state.id !== continuation.id || state.kind !== 'continuation' || state.stateIndex !== continuation.stateIndex || stableStringify(state.effectIds) !== stableStringify(continuation.effectIds)) {
        fail('continuation state table mismatch', { continuationId: continuation.id, stateIndex: index + 1 });
      }
    }

    const effectById = new Map(effects.map((entry) => [entry.id, entry]));
    const statementVisitor = (statement) => {
      if (statement.kind === 'effect') {
        const record = effectById.get(statement.effectId);
        if (record && stableStringify(statement.result) !== stableStringify(record.result)) fail('effect statement result differs from effect record', { effectId: statement.effectId });
        if (record && statement.continuationId !== record.continuationId) fail('effect statement continuation differs from effect record', { effectId: statement.effectId });
      }
      if (statement.kind === 'effect-collection') {
        const resultIds = (statement.results || []).map(item => item.effectId);
        if (stableStringify(resultIds) !== stableStringify(statement.effectIds)) fail('collection results must match the ordered slot bank');
        if (new Set((statement.results || []).map(item => item.localId)).size !== statement.max) fail('collection result locals must be unique');
        if (statement.results?.some(item => item.localId === statement.localId)) fail('collection output cannot alias a member result');
        for (const id of statement.effectIds || []) {
          if (effectById.get(id)?.continuationId !== statement.continuationId) fail('collection slot continuation differs from its owner', { effectId: id });
        }
      }
      if (['effect-group', 'effect-collection'].includes(statement.kind)) {
        for (const item of statement.results || []) {
          const record = effectById.get(item.effectId);
          if (!record || !record.result || record.result.localId !== item.localId) fail('effect-group result differs from effect record', { effectId: item.effectId, localId: item.localId });
        }
      }
    };
    statementVisitor.expression = () => {};
    if (plan.entry && Array.isArray(plan.entry.body)) walkStatements(plan.entry.body, statementVisitor);
    for (const handler of [...(plan.handlers || []), ...(plan.stages || []), ...(plan.helpers || [])]) walkStatements(handler.body, statementVisitor);

    if (!plan.summary || typeof plan.summary !== 'object') fail('plan summary is required');
    else {
      const expectedSummary = summarizeNativePlan(plan.entry && plan.entry.body, locals, effects, continuations, [...(plan.handlers || []), ...(plan.stages || []), ...(plan.helpers || [])]);
      for (const [key, expected] of Object.entries(expectedSummary)) {
        if (plan.summary[key] !== expected) fail(`summary ${key} mismatch`, { expected, actual: plan.summary[key] });
      }
    }
  }
  if (errors.length > 0) {
    const diagnostics = errors.map((entry) => diagnostic(undefined, undefined, contract.CANONICAL_NATIVE_PLAN_DIAGNOSTIC_CODES.PLAN_INVALID, entry.message, entry.detail));
    throw new CanonicalNativePlanError('Canonical native plan validation failed.', diagnostics);
  }
  return Object.freeze({
    ok: true,
    version: plan.version,
    planHash: plan.planHash,
    locals: plan.locals.length,
    effects: plan.effects.length,
    continuations: plan.continuations.length,
    statements: plan.summary.statementCount,
    expressions: plan.summary.expressionCount
  });
}

function buildCanonicalNativePlanLegacy(compiled, options = {}) {
  return new NativePlanBuilder(compiled, options).build();
}

function buildCanonicalNativePlan(compiled, options = {}) {
  return executeCanonicalNativePlanSpine(compiled, options, buildCanonicalNativePlanLegacy);
}

function writeCanonicalNativePlan(plan, targetFile) {
  const report = assertCanonicalNativePlan(plan);
  const file = path.resolve(targetFile);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${stableStringify(plan, 2)}\n`);
  return Object.freeze({ file, bytes: fs.statSync(file).size, planHash: report.planHash });
}

module.exports = Object.freeze({
  CANONICAL_NATIVE_PLAN_VERSION: contract.CANONICAL_NATIVE_PLAN_VERSION,
  CANONICAL_NATIVE_PLAN_COMPILER_VERSION,
  CANONICAL_NATIVE_PLAN_HASH_ALGORITHM: contract.CANONICAL_NATIVE_PLAN_HASH_ALGORITHM,
  CANONICAL_NATIVE_PLAN_OWNERSHIP_VERSION: contract.CANONICAL_NATIVE_PLAN_OWNERSHIP_VERSION,
  CanonicalNativePlanError,
  buildCanonicalNativePlan,
  collectCanonicalReportReferences: require('./report-reference-provenance').collectCanonicalReportReferences,
  validateCanonicalNativePlan: assertCanonicalNativePlan,
  writeCanonicalNativePlan,
  stableStringify
});
