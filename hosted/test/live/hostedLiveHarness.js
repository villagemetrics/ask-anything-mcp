// What the hosted live suites share: this branch's API served in the test process, the hosted
// function's handler in front of it, and a stand-in for Claude. Started once for a run however
// many suites use it, and stopped after the last.
//
//   const live = await hostedLive();              // needs VM_API_CHECKOUT, AWS_PROFILE=vmdev and openssl
//   const tokens = await live.connect(parent, undefined, { allowChanges: true, timeZone: 'America/New_York' });
//   const claude = await live.claude(tokens, 'legacy');          // or 'auto' for the 2026-07-28 protocol
//   await live.ask(tokens, 'list_children');                    // one call as a new conversation: text, or 'Error: …'
//   live.apiRequests     // every request the API received: { method, path, authorization, body }
//   live.logged          // every request record the function wrote
//   live.intercept = async request => ({ status: 503, body: {} });   // answer in the API's place, or return nothing
import { Agent } from 'node:https';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { startLocalApi } from '../../../test/live/localApi.js';
import { muteToolLogs } from '../../../src/utils/logger.js';
import { createHostedHandler } from '../../src/httpHandler.js';
import { createExchangeClient } from '../../src/exchange.js';
import { createSelectionStore } from '../../src/selectionStore.js';
import { createImportRows } from '../../src/importRows.js';
import { createCallStore } from '../../src/callStore.js';
import { loadConfig } from '../../src/config.js';
import { albEvent, connectClaude, ToolError } from '../claudeStandIn.js';

export const TABLE = 'assistant_tool_state';

let started;

async function start() {
  muteToolLogs();
  const EXCHANGE_SECRET = `test-${randomBytes(24).toString('base64url')}`;
  // Read by the API when it loads its settings; in development and production both sides read one SSM parameter.
  process.env.ASSISTANT_EXCHANGE_SECRET = EXCHANGE_SECRET;
  const api = await startLocalApi();
  const connectSite = api.apiRequire('./test/helpers/connectSiteHelpers');
  const secrets = api.apiRequire('./services/assistantConnection/secrets');
  const { connectSettings } = api.apiRequire('./services/assistantConnection/connectConfig');

  const live = { api, connectSite, secrets, EXCHANGE_SECRET, apiRequests: [], logged: [], intercept: undefined, secretReads: 0 };
  const served = await api.serveHttps(
    (request, body) => live.apiRequests.push({ method: request.method, path: request.url.split('?')[0], authorization: request.headers.authorization || '', body }),
    request => live.intercept?.(request)
  );
  live.agent = new Agent({ ca: readFileSync(served.certificatePath) });
  // The installed tools read the API's address from the environment.
  process.env.VM_API_BASE_URL = served.url;
  live.config = loadConfig({
    CONNECT_BASE_URL: connectSettings().baseUrl,
    VM_API_BASE_URL: served.url,
    EXCHANGE_SECRET_PARAMETER: '/vm/secrets/assistant_connection_exchange_secret',
    TOOL_STATE_TABLE: TABLE
  });
  live.documents = DynamoDBDocumentClient.from(new DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-1' }));

  /** The function's handler. `client` replaces DynamoDB for all its stored state; `secret` its exchange secret. */
  live.hostedHandler = ({ secret = EXCHANGE_SECRET, client = live.documents } = {}) => {
    const exchange = createExchangeClient({
      apiBaseUrl: live.config.apiBaseUrl,
      resource: live.config.resource,
      httpsAgent: live.agent,
      secret: { current: async () => secret, refresh: async () => { live.secretReads++; return secret; } }
    });
    return createHostedHandler({
      config: live.config, exchange, httpsAgent: live.agent,
      selectionStore: createSelectionStore({ tableName: TABLE, client }),
      importRows: createImportRows({ tableName: TABLE, client }),
      callStore: createCallStore({ tableName: TABLE, client }),
      log: record => live.logged.push(record)
    });
  };
  live.handle = live.hostedHandler();

  live.as = (user, call) => api.as(user, call);
  live.app = () => api.request(api.server);
  live.ok = (response, status = 200) => api.ok(response, status);
  live.connect = (user, client, choices) => connectSite.connect(api.server, user.email, client, choices);
  live.connectionIdOf = async user => (await connectSite.liveApproval(user.userId)).connectionId;
  live.claude = (tokens, mode = 'legacy', through = live.handle) => connectClaude(through, () => tokens.access_token, mode, live.config.resource);
  live.ask = async (tokens, name, args = {}, mode = 'legacy', through = live.handle) => {
    const conversation = await live.claude(tokens, mode, through);
    try {
      return await conversation.call(name, args);
    } catch (error) {
      if (error instanceof ToolError) return error.message;
      throw error;
    } finally {
      await conversation.close();
    }
  };
  live.post = (tokens, body, through = live.handle, headers = {}) =>
    through(albEvent('POST', body, { ...(tokens ? { authorization: `Bearer ${tokens.access_token}` } : {}), ...headers }));
  live.stored = async Key => (await live.documents.send(new GetCommand({ TableName: TABLE, Key, ConsistentRead: true }))).Item || null;
  live.dataRequests = () => live.apiRequests.filter(request => request.path !== '/v1/assistant-connection/exchange');
  /** Before each test: forget what earlier tests sent and stop answering for the API. */
  live.reset = () => {
    live.apiRequests.length = 0;
    live.logged.length = 0;
    live.intercept = undefined;
  };
  return live;
}

export function hostedLive() {
  started ??= start();
  return started;
}

// Registered on the root suite when the first live suite loads this file. A script that uses
// the harness outside the test runner (assistantExerciseBridge.js) stops the API itself.
if (typeof after === 'function') {
  after(async function () {
    if (started) (await started).api.stop();
  });
}
