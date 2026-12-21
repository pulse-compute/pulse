'use strict';

const contract = require('@pulse-compute/wasm-contracts/provider/toolchain').hostExtensions;

// Routing entries describe the dispatcher, not a parallel array of private
// bodies. Prove membership by registration (a function may be mounted twice).
function routerOwners(plan, handlers, sites, reject) {
  const { entries, entryRouter } = plan.routing;
  const owners = new Map(handlers.map(h => [h.id, h]));
  const registrations = new Map();
  const privateRoutes = [];
  const path = [entryRouter], ends = [entries.length];
  if (!entryRouter || owners.size !== handlers.length) reject('route-owner');
  for (const [index, entry] of entries.entries()) {
    while (index === ends.at(-1)) { ends.pop(); path.pop(); }
    if (!entry.stableId || registrations.has(entry.stableId) || entry.index !== index
      || entry.router !== path.at(-1) || !Array.isArray(entry.routerPath) || entry.routerPath.length !== path.length
      || path.some((id, i) => entry.routerPath[i] !== id)) reject('router-layout');
    registrations.set(entry.stableId, entry);
    const handler = owners.get(entry.stableId);
    if (entry.kind !== 'route' && (handler || entry.nativeBody)) reject('route-owner');
    if (entry.kind === 'mount') {
      const end = entry.parentContinueIndex;
      if (typeof entry.childRouter !== 'string' || !entry.childRouter || path.includes(entry.childRouter) || entry.childStartIndex !== index + 1
        || !Number.isInteger(end) || end <= index + 1 || end > ends.at(-1) || entry.nextIndex !== end)
        reject('mount-range');
      const selector = entry.eligibility;
      if (selector !== undefined && (!selector || typeof selector.state !== 'string'
        || typeof selector.equals !== 'string' || Object.keys(selector).length !== 2)) reject('mount-selector');
      path.push(entry.childRouter);
      ends.push(end);
      continue;
    }
    if (entry.eligibility != null || entry.nextIndex !== index + 1) reject('router-layout');
    if (entry.kind === 'use' || (entry.kind === 'error' && path.length === 1)) continue;
    if (entry.kind !== 'route') reject('router-entry');
    // A continuing route (for example a selector calling next()) is
    // lowered inline. It has a registration but neither a private body
    // nor a handler-call. Never treat a partially wired body as inline.
    if (!entry.handlerId) reject('route-owner');
    if (!handler && entry.nativeBody === undefined) continue;
    privateRoutes.push(entry.stableId);
    if (!handler || !handler.handlerId || handler.handlerId !== entry.handlerId
      || handler.family !== 'terminal-route' || entry.nativeBody?.family !== handler.family) reject('route-owner');
  }

  // Extension sites must occur only in the private route body. Never infer
  // permission for the dispatcher or an admission stage from its child.
  let calls = 0;
  function dispatch(body, nested) {
    for (const statement of body) {
      if (statement.kind === 'if') {
        dispatch(statement.then, nested);
        dispatch(statement.else, nested);
      }
      if (statement.kind === 'pure-loop' || statement.kind === 'read-loop') dispatch(statement.body, true);
      for (const id of statement.effectIds || []) {
        if (sites.has(id)) reject('route-owner', sites.get(id).effect);
      }
      if (sites.has(statement.effectId)) reject('route-owner', sites.get(statement.effectId).effect);
      if (statement.kind !== 'handler-call') continue;
      if (nested || !statement.handlerId || privateRoutes[calls++] !== statement.handlerId) reject('route-owner');
    }
  }
  dispatch(plan.entry.body, false);
  if (calls !== privateRoutes.length || calls !== owners.size) reject('route-owner');
  for (const stage of plan.stages || []) {
    if (!Array.isArray(stage.body) || !stage.registrations?.length) reject('stage-registration');
    dispatch(stage.body, true);
    for (const ref of stage.registrations) {
      const entry = registrations.get(ref.entryId);
      if (entry?.kind !== 'use' || entry.handlerId !== stage.handlerId || ref.nextIndex !== entry.nextIndex
        || !Array.isArray(ref.effectIds) || ref.effectIds.some(id => sites.has(id))) reject('stage-registration');
    }
  }
  return registrations;
}

function belongsToRoute(site, entry) {
  return site.routerEntryStableId === entry.stableId && site.applicationEntryStableId === entry.stableId
    && site.routerEntryKind === 'route' && site.applicationEntryKind === 'route'
    && site.routerEntryIndex === entry.index && site.applicationEntryIndex === entry.index
    && site.routeRuntimeId === entry.routeRuntimeId && site.routeStableId === entry.routeStableId;
}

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
  function reject(reason = 'result-binding', effect = selected[0].effect) {
    try {
      contract.fail('PLACEMENT', 'Unsupported returning placement: ' + reason + '.', effect);
    } catch (error) {
      error.detail = Object.freeze({ ...error.detail, placementReason: reason });
      throw error;
    }
  }
  const routed = plan.entry?.kind === 'router';
  const entries = plan.routing?.entries || [];
  const handlers = plan.handlers || [];
  if (plan.packages?.application || options.bodyForwarding || options.guestUnits?.length
    || (routed ? !entries.length || !handlers.length
      : plan.entry?.kind !== 'handler' || entries.length || handlers.length)) reject('returning-layout');
  const registrations = routed ? routerOwners(plan, handlers, sites, reject) : null;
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
  function visit(body, scope, path, producers, handler) {
    for (const [i, statement] of body.entries()) {
      const location = path + '[' + i + ']';
      if (statement.kind === 'if') {
        visit(statement.then, scope, location + '.then', new Map(producers), handler);
        visit(statement.else, scope, location + '.else', new Map(producers), handler);
      }
      const site = sites.get(statement.effectId);
      if (!site) continue;
      const { effect, artifact } = site;
      const result = effect.result;
      const local = plan.locals?.find(row => row.id === result.localId);
      const continuation = plan.continuations?.find(row => row.id === effect.continuationId);
      if (routed) {
        const entry = registrations.get(scope);
        if (entry?.kind !== 'route' || !belongsToRoute(effect, entry)
          || !handler.localIds?.includes(result.localId)) reject('route-owner', effect);
        const state = plan.states?.[continuation?.stateIndex];
        if (!continuation || !belongsToRoute(continuation, entry) || !state
          || state.stateIndex !== continuation.stateIndex || state.id !== continuation.id
          || state.kind !== 'continuation' || state.continuationKind !== 'host.extension'
          || state.effectIds?.length !== 1 || state.effectIds[0] !== effect.id) reject('route-resume', effect);
      }
      if (seen.has(effect.id) || statement.kind !== 'effect' || statement.statementPath !== location
        || effect.statementPath !== location || statement.result?.mode !== 'bind'
        || statement.result.localId !== result.localId || statement.result.localName !== result.localName
        || statement.result.valueKind !== result.valueKind || local?.scopeId !== scope
        || local.name !== result.localName || local.statementPath !== location || local.valueKind !== result.valueKind
        || local.routerEntryStableId !== effect.routerEntryStableId
        || (!routed && effect.routerEntryStableId != null)
        || !effect.continuationId || statement.continuationId !== effect.continuationId
        || continuation?.kind !== 'host.extension' || continuation.statementPath !== location
        || continuation.routerEntryStableId !== effect.routerEntryStableId
        || continuation.effectIds?.length !== 1 || continuation.effectIds[0] !== effect.id) reject('result-binding', effect);
      for (const ref of contract.returning.checkEffect(effect, artifact.data.definition))
        if (producers.get(ref.localId) !== ref.operation) reject('result-binding', effect);
      producers.set(result.localId, effect.operation);
      seen.add(effect.id);
    }
  }
  if (routed) {
    for (const handler of handlers) {
      visit(handler.body, handler.id, 'handlers.' + handler.id + '.body', new Map(), handler);
    }
  } else visit(plan.entry.body, 'entry', 'entry.body', new Map());
  for (const { effect } of selected) if (!seen.has(effect.id)) reject('route-owner', effect);
  return Object.freeze(selected);
}

module.exports = { select };
