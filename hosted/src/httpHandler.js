// POST /mcp on the connect host: the whole of what Claude reaches. Each request stands alone.
// In order: refuse what is not this endpoint or comes from a browser, challenge anything without
// a working credential before any protocol handling, then hand the request to the MCP SDK.
//
//   const handle = createHostedHandler({ config, exchange, selectionStore, log });
//   export const handler = (event, context) => handle(event, context);    // load-balancer event in, response out
import { createMcpHandler, isLegacyRequest, isJsonContentType, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { readAlbEvent, toWebRequest, albResponse, encodedSize } from './albEvent.js';
import { createToolServer } from './toolServer.js';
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

export function createHostedHandler({ config, exchange, selectionStore, httpsAgent, log }) {
  const deps = { config, selectionStore, httpsAgent };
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

  async function dispatch(incoming, authInfo) {
    const request = toWebRequest(incoming, config.resource);
    let response;
    if (await isLegacyRequest(request, undefined, sdkOptions)) {
      // The earlier protocol, served without a session: a fresh server and transport per request.
      const server = createToolServer(deps, authInfo.extra.scope, 'legacy');
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, ...sdkOptions });
      await server.connect(transport);
      try {
        response = await transport.handleRequest(request, { authInfo });
        return { response, body: await response.text() };
      } finally {
        await server.close();
      }
    }
    response = await modern.fetch(request, { authInfo });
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
      const headers = { ...NO_STORE };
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
