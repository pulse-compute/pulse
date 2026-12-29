'use strict';

const http = require('node:http');
const { nativeResponseBody } = require('./native-response.js');
const { createRequestBudget } = require('@pulse-compute/runtime/host');
const { executeCanonicalNativeModule } = require('@pulse-compute/wasm-host-runtime/runtime/canonical-native-host');
const { createNodeProviderAdapter } = require('../runtime/canonical-api-runtime.js');
const { createNodeKvReference } = require('../runtime/conditional-kv.js');
const { createNodeJavascriptHandler, nodeRequestToWebRequest, requestUrl, writeWebResponseToNode } = require('../javascript/node-adapter.js');
const { statusForError } = require('../javascript/lifecycle.js');
const { normalizeOptions } = require('./config.js');
const { loadBuild } = require('./build.js');
const { createLauncherObservation } = require('./observation.js');
const { selectAdmissionPartition } = require('./admission.js');

function safeError(response, error, target) {
  if (response.destroyed) return;
  if (response.headersSent) { response.destroy(); return; }
  const status = target === 'native' && error?.code === 'PULSE_REQUEST_BODY_INVALID_UTF8'
    ? 400 : statusForError(error);
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' });
  response.end(status === 504 ? 'Gateway Timeout' : status === 413 ? 'Payload Too Large' : status === 400 ? 'Bad Request' : 'Internal Server Error');
}

function nativeHandler(build, options) {
  const providerAdapter = createNodeProviderAdapter(options);
  return async (request, response, signal, observation) => {
    const budget = createRequestBudget({ ...options, signal });
    const cancelled = () => observation.cancel(budget.signal.reason?.code === 'PULSE_REQUEST_DEADLINE_EXCEEDED' ? 'deadline' : 'cancelled');
    budget.signal.addEventListener('abort', cancelled, { once: true });
    if (budget.signal.aborted) cancelled();
    let packageCapture, uploadInput;
    try {
      const upload = build.native.plan.capabilities.includes('s3.putBody');
      const adapted = await budget.race(nodeRequestToWebRequest(request, {
        ...options, s3: upload ? options.s3 : undefined, signal: budget.signal
      }));
      packageCapture = adapted.packageCapture;
      if (upload) {
        uploadInput = require('../javascript/incoming-body.js').createIncomingBody(adapted.request,
          {...options, requestHeaders: adapted.headerPairs});
        if (!uploadInput) throw new TypeError('Missing S3 upload binding.');
        response.setHeader('connection', 'close');
      }
      const input = { method: adapted.method, url: adapted.request.url, headers: adapted.headerPairs,
        body: !uploadInput && adapted.request.body ? Buffer.from(await budget.race(adapted.request.arrayBuffer())) : undefined };
      observation.phase('executionMs');
      const execution = await executeCanonicalNativeModule(build.native, {
        executionObserver: observation,
        ...options, ...packageCapture?.options, incomingBody:uploadInput, providerAdapter, request: input, requestBudget: budget, signal: budget.signal,
        maxBodyBytes: options.maxRequestBodyBytes
      });
      observation.phase('responseMs');
      const result = execution.response;
      const suppressed = adapted.method === 'HEAD' || [204, 205, 304].includes(result.status);
      let body = result.bodyStream ?? result.body ?? null;
      if (suppressed && result.bodyStream) {
        if (typeof body.cancel === 'function') await budget.race(observation.cleanup('body', () => body.cancel()));
        else body.destroy?.();
      }
      if (!suppressed) body = nativeResponseBody(body);
      const webResponse = new Response(suppressed ? null : body, { status: result.status, headers: result.headers });
      await writeWebResponseToNode(webResponse, response, { requestMethod: adapted.method, requestBudget: budget, signal: budget.signal, executionObserver: observation });
    } finally {
      try {
        if (uploadInput) await observation.cleanup('body', () => uploadInput.close());
        if (packageCapture) observation.cleanup('capture', () => packageCapture.close());
      } finally { budget.signal.removeEventListener('abort', cancelled); budget.close(); }
    }
  };
}

/** Create a production HTTP lifecycle over one immutable, trusted pulse build. */
function createNodeLauncher(input) {
  const options = normalizeOptions(input);
  const observation = createLauncherObservation(options);
  let generationId = 0;
  let state = 'created', generation, starting, stopping, lastClose = Object.freeze({ forced: false, abortedRequests: 0, pendingEffects: 0, pendingCleanup: 0 });
  // Snapshot the build once; restart is a fresh host generation, not hot reload.
  const build = loadBuild(options);
  // Validate host bindings before entering any lifecycle transition.
  const { createNodeJavascriptBindingCapabilities } = require('../javascript/bindings-adapter.js');
  createNodeJavascriptBindingCapabilities(options);
  function status() {
    const address = generation?.server.address();
    return Object.freeze({ state, target: options.target, buildId: build.identity,
      activeRequests: generation?.active.size || 0, generation: generationId,
      observation: observation.snapshot(),
      address: address && typeof address === 'object' ? Object.freeze({ host: address.address, port: address.port }) : null });
  }
  function start() {
    if (state === 'ready') return Promise.resolve(status());
    if (state === 'starting') return starting;
    if (state === 'draining') return Promise.reject(new Error('Node launcher is draining; await close before start.'));
    state = 'starting';
    const id = ++generationId;
    const active = new Set(), sockets = new Set();
    const execution = { ...options, kvReference: createNodeKvReference({ kv: structuredClone(options.kv || {}) }),
      fetchImplementation: options.networkFetch ? globalThis.fetch : undefined,
      liveFetch: options.networkFetch, schemaCodecs: build.schemaCodecs, packageArtifacts: build.packageArtifacts };
    const javascript = options.target === 'javascript' ? createNodeJavascriptHandler(build.application, execution) : null;
    const native = options.target === 'native' ? nativeHandler(build, execution) : null;
    const current = { active, sockets, server: null, onIdle: null };
    const server = http.createServer({
      headersTimeout: options.headersTimeoutMs, requestTimeout: Math.max(options.maxDurationMs, options.headersTimeoutMs),
      keepAliveTimeout: options.keepAliveTimeoutMs, maxHeaderSize: 16384
    }, (request, response) => {
      const reject = (code, message) => { response.writeHead(code, { connection: 'close', 'content-type': 'text/plain; charset=utf-8' }); response.end(message); };
      const pathname = (request.url || '/').split('?')[0];
      if (pathname === options.readinessPath) {
        response.setHeader('cache-control', 'no-store');
        response.setHeader('connection', 'close');
        if (!['GET', 'HEAD'].includes(request.method)) { response.setHeader('allow', 'GET, HEAD'); reject(405, 'Method Not Allowed'); return; }
        response.statusCode = state === 'ready' && generation === current ? 200 : 503;
        response.end(request.method === 'HEAD' ? undefined : response.statusCode === 200 ? 'ready' : 'not ready');
        return;
      }
      if (state !== 'ready' || generation !== current) { observation.reject(id, 'draining'); reject(503, 'Service Unavailable'); return; }
      let partition;
      if (options.admission) {
        try { partition = selectAdmissionPartition(options.admission, request.method, new URL(requestUrl(request, options)).pathname); }
        catch (_) { observation.reject(id, 'invalid-request'); reject(400, 'Bad Request'); return; }
      }
      if (!observation.hasCapacity(partition)) { observation.reject(id, 'capacity', partition); reject(503, 'Service Unavailable'); return; }
      const scope = observation.begin(id, partition);
      const controller = new AbortController();
      const cancelled = () => scope.cancel('cancelled');
      controller.signal.addEventListener('abort', cancelled, { once: true });
      active.add(controller);
      const disconnect = () => controller.abort(new Error('Node launcher request disconnected.'));
      const closed = () => { if (!response.writableFinished) disconnect(); };
      request.once('aborted', disconnect); response.once('close', closed);
      // Each invocation owns its own cancellation signal, including forced drain.
      const run = javascript
        ? javascript(request, response, controller.signal, scope)
        : native(request, response, controller.signal, scope);
      let failed = false;
      Promise.resolve(run).catch(error => { failed = true; safeError(response, error, options.target); }).finally(() => {
        request.removeListener('aborted', disconnect); response.removeListener('close', closed);
        controller.signal.removeEventListener('abort', cancelled);
        active.delete(controller);
        scope.finish({ failed, status: response.headersSent ? response.statusCode : null });
        current.onIdle?.();
      });
    });
    current.server = server; generation = current;
    server.maxConnections = options.maxConnections;
    server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
    // This listener remains after listen to prevent an unhandled server error.
    server.on('error', () => { if (state === 'ready' && generation === current) void close(); });
    starting = new Promise((resolve, reject) => {
      const error = () => { server.removeListener('listening', ready); state = 'stopped'; reject(new Error('Node launcher could not listen.')); };
      const ready = () => { server.removeListener('error', error); state = 'ready'; resolve(status()); };
      server.once('error', error); server.once('listening', ready);
      try { server.listen(options.port, options.host); } catch (cause) { server.removeListener('error', error); error(); }
    });
    return starting;
  }
  function close() {
    if (state === 'starting') return starting.then(() => close(), () => lastClose);
    if (state === 'draining') return stopping;
    if (state === 'created' || state === 'stopped') { state = 'stopped'; return Promise.resolve(lastClose); }
    state = 'draining';
    const current = generation;
    stopping = new Promise(resolve => {
      let closed = false, finished = false;
      const finish = result => {
        if (finished) return;
        finished = true; clearTimeout(timer); current.onIdle = null; observation.onIdle(undefined);
        state = 'stopped'; lastClose = Object.freeze({ ...result, pendingEffects: observation.snapshot().effects.pending, pendingCleanup: observation.snapshot().cleanup.pending });
        observation.drained(generationId, result.forced); resolve(lastClose);
      };
      const check = () => { if (closed && current.active.size === 0 && observation.isIdle()) finish({ forced: false, abortedRequests: 0 }); };
      const timer = setTimeout(() => {
        const abortedRequests = current.active.size;
        for (const controller of current.active) controller.abort(new Error('Node launcher drain deadline exceeded.'));
        for (const socket of current.sockets) socket.destroy();
        finish({ forced: true, abortedRequests });
      }, options.shutdownTimeoutMs);
      current.onIdle = check; observation.onIdle(check);
      current.server.close(() => { closed = true; check(); });
      current.server.closeIdleConnections();
    });
    return stopping;
  }
  return Object.freeze({ start, close, status });
}

module.exports = { createNodeLauncher };
