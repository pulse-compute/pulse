'use strict';

const contract = require('@pulse-compute/wasm-contracts/provider/toolchain').hostExtensions;

// Only prove placement here. Bound locals and response authority have different
// lifetimes, so a returning effect must never enter the terminal token path.
function select(plan, options, artifacts) {
  const selected = [];
  const sites = new Map();
  for (const [index, effect] of plan.effects.entries()) {
    if (effect.kind !== 'host.extension') continue;
    if (!effect.id || sites.has(effect.id)) contract.fail('CONFLICT', 'Duplicate returning effect site.', effect);
    const site = Object.freeze({ effect, index, artifact: artifacts.find(a => contract.matches(effect, a)) });
    sites.set(effect.id, site);
    selected.push(site);
  }
  const reject = (effect = selected[0].effect) =>
    contract.fail('PLACEMENT', 'Returning effects must bind once in their own HTTP handler or Router route.', effect);
  const routed = plan.entry?.kind === 'router';
  const entries = plan.routing?.entries || [];
  const handlers = plan.handlers || [];
  if (plan.packages?.application || options.bodyForwarding || options.guestUnits?.length
    || (routed ? !entries.length || entries.some(e => e.kind !== 'route') || handlers.length !== entries.length
      : plan.entry?.kind !== 'handler' || entries.length || handlers.length)) reject();
  if (!Number.isInteger(options.maxDurationMs) || options.maxDurationMs < 1 || options.maxDurationMs > 30000)
    contract.fail('BINDING', 'Returning effects require fastly.maxDurationMs.', selected[0].effect);

  const declarations = (plan.packages?.effects || []).filter(row => row.kind === 'host.extension');
  if (declarations.length !== sites.size || declarations.some(row =>
    row.capability !== 'host.extension' || row.result !== 'object' || row.placement !== 'variable'
    || !artifacts.some(a => contract.matches(row, a)))) reject();
  for (const artifact of artifacts) {
    if (declarations.filter(row => contract.matches(row, artifact)).length
      !== selected.filter(site => site.artifact === artifact).length) reject();
  }
  const seen = new Set();
  function visit(body, scope, path, producers) {
    for (const [i, statement] of body.entries()) {
      const location = path + '[' + i + ']';
      if (statement.kind === 'if') {
        visit(statement.then, scope, location + '.then', new Map(producers));
        visit(statement.else, scope, location + '.else', new Map(producers));
      }
      const site = sites.get(statement.effectId);
      if (!site) continue;
      const { effect, artifact } = site;
      const result = effect.result;
      const local = plan.locals?.find(row => row.id === result.localId);
      const continuation = plan.continuations?.find(row => row.id === effect.continuationId);
      if (seen.has(effect.id) || statement.kind !== 'effect' || statement.statementPath !== location
        || effect.statementPath !== location || statement.result?.mode !== 'bind'
        || statement.result.localId !== result.localId || statement.result.localName !== result.localName
        || statement.result.valueKind !== result.valueKind || local?.scopeId !== scope
        || local.name !== result.localName || local.statementPath !== location || local.valueKind !== result.valueKind
        || local.routerEntryStableId !== effect.routerEntryStableId
        || (routed ? effect.routerEntryStableId !== scope || effect.routerEntryKind !== 'route'
          || effect.applicationEntryStableId !== scope || effect.applicationEntryKind !== 'route' : effect.routerEntryStableId != null)
        || !effect.continuationId || statement.continuationId !== effect.continuationId
        || continuation?.kind !== 'host.extension' || continuation.statementPath !== location
        || continuation.routerEntryStableId !== effect.routerEntryStableId
        || continuation.effectIds?.length !== 1 || continuation.effectIds[0] !== effect.id) reject(effect);
      for (const ref of contract.returning.checkEffect(effect, artifact.data.definition))
        if (producers.get(ref.localId) !== ref.operation) reject(effect);
      producers.set(result.localId, effect.operation);
      seen.add(effect.id);
    }
  }
  if (routed) {
    for (const handler of handlers) {
      if (!entries.some(entry => entry.stableId === handler.id)) reject();
      visit(handler.body, handler.id, 'handlers.' + handler.id + '.body', new Map());
    }
  } else visit(plan.entry.body, 'entry', 'entry.body', new Map());
  for (const { effect } of selected) if (!seen.has(effect.id)) reject(effect);
  return Object.freeze(selected);
}

module.exports = { select };
