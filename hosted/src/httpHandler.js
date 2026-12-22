// POST /mcp on the connect host: the whole of what Claude reaches. Each request stands alone.
// In order: refuse what is not this endpoint or comes from a browser, challenge anything without
// a working credential before any protocol handling, then hand the request to the MCP SDK.
//
// The earlier protocol has sessions, and cancels a call with a separate request. Both are kept
// here in stored rows (callStore.js), never in memory: a successful initialize is answered with
// an MCP-Session-Id bound to the approval, every later request must carry it, a cancellation
// marks the matching import call's record, and that call checks its record before each dispatch.
//
//   const handle = createHostedHandler({ config, exchange, selectionStore, importRows, callStore, log });
//   export const handler = (event, context) => handle(event, context);    // load-balancer event in, response out
import { createMcpHandler, isLegacyRequest, isJsonContentType, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { readAlbEvent, toWebRequest, albResponse, encodedSize } from './albEvent.js';
import { createToolServer, RECORDED_CALL_TOOLS } from './toolServer.js';
import { MAX_MESSAGE_BYTES, WORK_BUDGET_MS, RESERVE_MS } from './config.js';
import { CONNECTION_ENDED_MESSAGE } from '../../src/clients/vmApiClient.js';

// A request that repeats one of these is refused: two values would let two readers disagree.
const SINGLE_VALUE_HEADERS = ['authorization', 'origin', 'host', 'content-type', 'content-length', 'mcp-protocol-version', 'mcp-session-id', 'mcp-method', 'mcp-name'];
const ACCESS_TOKEN = /^vmc_at_[A-Za-z0-9_-]{43}$/;
const EXCHANGE_TIMEOUT_MS = 10_000;
const NO_STORE = { 'cache-control': 'no-store' };
const QUIET = { debug() {}, info() {}, warn() {}, error() {} };

const json = (status, body, headers = {}) =>
  albResponse(status, { 'content-type': 'application/json', ...NO_STORE, ...headers }, JSON.stringify(body));
const methodNotAllowed = () => json(405, { error: 'method_not_allowed' }, { allow: 'POST' });
const rpcError = (status, code, message, id = null) => json(status, { jsonrpc: '2.0', error: { code, message }, id });
const CANCELLED_BEFORE_START = 'This call was cancelled before it started. Nothing was sent.';

/** The one JSON-RPC message in a body, or null for a batch or anything else. */
function singleMessage(body) {
  try {
    const parsed = JSON.parse(body);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
const isRpcId = id => typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));

export function createHostedHandler({ config, exchange, selectionStore, importRows, callStore, httpsAgent, log }) {
  const deps = { config, selectionStore, importRows, httpsAgent };
  const factory = ctx => createToolServer(deps, ctx.authInfo.extra.scope, ctx.era);
  const sdkOptions = { maxRequestBodySize: MAX_MESSAGE_BYTES };
  const modern = createMcpHandler(factory, { legacy: 'reject', responseMode: 'json', maxSubscriptions: 0, logger: QUIET, ...sdkOptions });

  function challenge({ tokenSent, ended = false }) {
    let value = `Bearer resource_metadata="${config.resourceMetadataUrl}"`;
    if (tokenSent) value += ', error="invalid_token"';
    if (ended) value += `, error_description="${CONNECTION_ENDED_MESSAGE}"`;
    const body = tokenSent ? { error: 'invalid_token' } : { error: 'unauthorized' };
    if (ended) body.error_description = CONNECTION_ENDED_MESSAGE;
    return json(401, body, { 'www-authenticate': value });
  }

  /**
   * The earlier protocol: a fresh server and transport per request, with the session and the
   * import-call records read from storage. Resolves with the SDK's response, or with `direct`,
   * a response decided here.
   */
  async function legacy(incoming, authInfo) {
    const { scope } = authInfo.extra;
    const { connectionId } = scope.grant;
    const message = singleMessage(incoming.body);
    const opening = message?.method === 'initialize';
    const sessionId = incoming.headers.get('mcp-session-id')?.[0];
    scope.record.era = 'legacy';
    let recorded = null;
    try {
      if (!opening) {
        if (!sessionId) return { direct: rpcError(400, -32000, 'Bad Request: Mcp-Session-Id header is required'), outcome: 'session_missing' };
        // Unknown, expired, or opened under another approval.
        if (!await callStore.sessionIsLive(connectionId, sessionId)) return { direct: rpcError(404, -32001, 'Session not found'), outcome: 'session_unknown' };
      }
      if (message?.method === 'notifications/cancelled') {
        scope.record.rpc = 'notifications/cancelled';
        // Marked before the answer, so the call's next dispatch sees it. The reason is never kept.
        if (isRpcId(message.params?.requestId)) await callStore.cancel(connectionId, sessionId, message.params.requestId);
        return { direct: albResponse(202, { ...NO_STORE }, ''), outcome: 'served' };
      }
      if (message?.method === 'tools/call' && RECORDED_CALL_TOOLS.has(message.params?.name) && isRpcId(message.id)) {
        const registration = await callStore.register(connectionId, sessionId, message.id, scope.deadlineEpochMs);
        if (registration === 'cancelled') {
          const result = { content: [{ type: 'text', text: `Error: ${CANCELLED_BEFORE_START}` }], isError: true };
          return { direct: json(200, { jsonrpc: '2.0', id: message.id, result }), outcome: 'cancelled_before_start' };
        }
        if (registration === 'duplicate') {
          return { direct: rpcError(400, -32600, 'This request ID was already used in this session', message.id), outcome: 'duplicate_call' };
        }
        recorded = message.id;
        scope.confirmRunning = () => callStore.isRunning(connectionId, sessionId, recorded);
      }
    } catch {
      // Without the stored record nothing can be proved about the session or the call.
      return { direct: json(503, { error: 'temporarily_unavailable' }, { 'retry-after': '5' }), outcome: 'state_unavailable' };
    }

    const server = createToolServer(deps, scope, 'legacy');
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, ...sdkOptions });
    await server.connect(transport);
    let response;
    let body;
    try {
      response = await transport.handleRequest(toWebRequest(incoming, config.resource), { authInfo });
      body = await response.text();
    } finally {
      await server.close();
      // The answer is already decided, so a record that could not be marked complete does not
      // fail it: the record expires on its own, and the request's log line says so.
      if (recorded !== null) await callStore.complete(connectionId, sessionId, recorded).catch(() => { scope.record.callRecord = 'not_completed'; });
    }
    const headers = {};
    if (opening && response.status === 200 && singleMessage(body)?.result) {
      try {
        headers['mcp-session-id'] = await callStore.openSession(connectionId);
      } catch {
        return { direct: json(503, { error: 'temporarily_unavailable' }, { 'retry-after': '5' }), outcome: 'state_unavailable' };
      }
    }
    return { response, body, headers };
  }

  async function dispatch(incoming, authInfo) {
    // Each reader gets a request of its own. One request read twice, through a copy, came back
    // empty to the second reader when stored state was read between the two.
    const request = () => toWebRequest(incoming, config.resource);
    if (await isLegacyRequest(request(), undefined, sdkOptions)) return legacy(incoming, authInfo);
    const response = await modern.fetch(request(), { authInfo });
    return { response, body: await response.text() };
  }

  async function answer(incoming, record, deadlineEpochMs, receivedAt) {
    if (incoming.path !== '/mcp') return json(404, { error: 'not_found' });
    if (SINGLE_VALUE_HEADERS.some(name => (incoming.headers.get(name) || []).length > 1)) {
      record.outcome = 'duplicate_header';
      return json(400, { error: 'invalid_request' });
    }
    // Claude calls from its own servers and sends no Origin. A browser page does, and is refused.
    if (incoming.headers.has('origin')) {
      record.outcome = 'browser_origin';
      return json(403, { error: 'forbidden' });
    }
    if (incoming.method !== 'GET' && incoming.method !== 'POST') return methodNotAllowed();
    if (incoming.body.length > MAX_MESSAGE_BYTES) {
      record.outcome = 'request_too_large';
      return json(413, { error: 'request_too_large' });
    }

    const authorization = incoming.headers.get('authorization')?.[0];
    if (authorization === undefined) {
      record.outcome = 'no_credential';
      return challenge({ tokenSent: false });
    }
    const subjectToken = /^Bearer (\S+)$/i.exec(authorization)?.[1];
    if (!subjectToken || !ACCESS_TOKEN.test(subjectToken)) {
      record.outcome = 'invalid_credential';
      return challenge({ tokenSent: true });
    }
    const exchanged = await exchange(subjectToken, { timeoutMs: Math.min(EXCHANGE_TIMEOUT_MS, Math.max(1, deadlineEpochMs - Date.now())) });
    if (exchanged.outcome === 'invalid') {
      record.outcome = exchanged.approvalEnded ? 'approval_ended' : 'invalid_credential';
      return challenge({ tokenSent: true, ended: exchanged.approvalEnded });
    }
    if (exchanged.outcome !== 'granted') {
      // 'rejected' means the API refused this function's own secret: a deployment fault, alarmed on.
      record.outcome = exchanged.outcome === 'rejected' ? 'service_identity_rejected' : 'exchange_unavailable';
      return json(503, { error: 'temporarily_unavailable' }, { 'retry-after': '5' });
    }
    const { grant } = exchanged;
    if (incoming.method === 'GET') return methodNotAllowed();
    // The API credential must outlast the work this request may still do. When Claude's own
    // credential is about to expire it cannot; the challenge makes Claude renew and ask again.
    if (grant.expiresAtEpochMs < deadlineEpochMs + RESERVE_MS) {
      record.outcome = 'credential_expiring';
      return challenge({ tokenSent: true });
    }
    if (!isJsonContentType(incoming.headers.get('content-type')?.[0])) {
      return json(415, { error: 'unsupported_media_type' });
    }

    const scope = { grant, deadlineEpochMs, receivedAt, record };
    const authInfo = { token: 'exchanged', clientId: 'claude', scopes: [], extra: { scope } };
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadlineEpochMs + RESERVE_MS / 2 - Date.now()), 'late'); });
    try {
      const served = await Promise.race([dispatch(incoming, authInfo), late]);
      if (served === 'late') {
        record.outcome = 'timeout';
        return json(504, { error: 'timeout' });
      }
      if (served.direct) {
        record.outcome = served.outcome;
        return served.direct;
      }
      const headers = { ...NO_STORE, ...served.headers };
      for (const name of ['content-type', 'allow', 'mcp-protocol-version']) {
        const value = served.response.headers.get(name);
        if (value) headers[name] = value;
      }
      record.outcome = 'served';
      return albResponse(served.response.status, headers, served.body);
    } finally {
      clearTimeout(timer);
    }
  }

  return async function handle(event, context) {
    const receivedAt = Date.now();
    const remaining = context?.getRemainingTimeInMillis?.();
    const deadlineEpochMs = Math.min(receivedAt + WORK_BUDGET_MS, remaining === undefined ? Infinity : receivedAt + remaining - RESERVE_MS);
    const record = {};
    let response;
    try {
      const incoming = readAlbEvent(event);
      record.method = incoming.method;
      record.requestBytes = incoming.body.length;
      response = await answer(incoming, record, deadlineEpochMs, receivedAt);
      if (encodedSize(response) > MAX_MESSAGE_BYTES) {
        record.outcome = 'response_too_large';
        response = json(500, { error: 'response_too_large' });
      }
    } catch (error) {
      record.outcome = 'internal_error';
      record.errorName = error?.name;
      response = json(500, { error: 'internal_error' });
    }
    record.status = response.statusCode;
    record.outcome ??= 'refused';
    record.durationMs = Date.now() - receivedAt;
    record.responseBytes = encodedSize(response);
    log(record);
    return response;
  };
}
