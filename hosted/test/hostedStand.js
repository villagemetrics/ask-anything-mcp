// The whole hosted function as deployed, with only the VillageMetrics API stood in for: the real
// credential exchange client, tools and stored state (the development assistant_tool_state
// table). Each family is one approval, and the API tells families apart only by the credential a
// request carries, as the real one does.
//
//   export AWS_PROFILE=vmdev
//   const stand = await startHostedStand();      // or { reportToolsEnabled: false }, as production is before its release
//   const lindsey = stand.family({ children: [{ childId, fullName: 'Maya Thompson', preferredName: 'Maya' }], allowChanges: true });
//   lindsey.answers['GET /v1/feed/:childId'] = { items: [], nextOffset: null };   // or a function of the request
//   const claude = await stand.claude(lindsey, 'legacy');     // or 'auto' for the 2026-07-28 protocol
//   await stand.ask(lindsey, 'list_children');                // one call as a new conversation: the answer, parsed when it is JSON, or 'Error: …'
//   lindsey.refusal = { status: 500, body: {} };              // every read answers this until it is set back to null
//   stand.sent(lindsey)          // what the API received under this family's credential, past the exchange
//   lindsey.imports              // its email import routes (test/emailImport/fakeImportApi.js): script answers, mark emails saved
//   stand.answerAnyone['POST /v1/assistant-connection/report-guides'] = () => ({});    // a route with no child in its path
//   stand.logged                 // every request record the function wrote
//   await stand.stop();          // removes every row the run stored
//
// Rows are named hosted-tools-test-… and also expire on their own within a day. They carry no
// isTestData mark, because the api repository's test teardown deletes every marked row of this
// table and would take them away in the middle of a run.
import { randomBytes, randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { muteToolLogs } from '../../src/utils/logger.js';
import { createHostedHandler } from '../src/httpHandler.js';
import { createExchangeClient } from '../src/exchange.js';
import { createSelectionStore, pointerKey, selectionKey, guardKey } from '../src/selectionStore.js';
import { createImportRows } from '../src/importRows.js';
import { createCallStore } from '../src/callStore.js';
import { loadConfig } from '../src/config.js';
import { connectClaude, ToolError } from './claudeStandIn.js';
import { startStandInApi } from './standInApi.js';
import { FakeImportApi } from '../../test/emailImport/fakeImportApi.js';

const TABLE = 'assistant_tool_state';
const RESOURCE = 'https://connect.example/mcp';

/** The development table these tests store their rows in, and the names and cleanup of those rows. */
export function developmentTable() {
  if (process.env.AWS_PROFILE !== 'vmdev' && process.env.AWS_ENV !== 'dev') {
    throw new Error('These tests write rows to the development assistant_tool_state table. Export AWS_PROFILE=vmdev.');
  }
  const documents = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1' }), { marshallOptions: { removeUndefinedValues: true } });
  const partitions = new Set();
  const expiresAt = () => Math.floor(Date.now() / 1000) + 24 * 60 * 60;
  const get = async Key => (await documents.send(new GetCommand({ TableName: TABLE, Key, ConsistentRead: true }))).Item || null;
  const put = Item => documents.send(new PutCommand({ TableName: TABLE, Item: { schemaVersion: 1, expiresAt: expiresAt(), ...Item } }));
  return {
    name: TABLE,
    documents,
    /** An ID no other run uses, whose rows are removed by `clear`. */
    id(kind) {
      const id = `hosted-tools-test-${kind}-${randomUUID()}`;
      for (const { partition } of [pointerKey(id), selectionKey(id, ''), guardKey(id)]) partitions.add(partition);
      return id;
    },
    /** What the API stores for a child it lets an approval select: the child's guard and both selection rows, under one revision. */
    async select(connectionId, childId, expectedRevision) {
      const [pointer, selection] = await Promise.all([get(pointerKey(connectionId)), get(selectionKey(childId, connectionId))]);
      if (expectedRevision !== undefined && (pointer?.selectionRevision ?? null) !== expectedRevision) return null;
      if (pointer && selection?.selectionRevision === pointer.selectionRevision) return pointer.selectionRevision;
      const selectionRevision = randomBytes(18).toString('base64url');
      await Promise.all([guardKey(childId), { ...selectionKey(childId, connectionId), selectionRevision }].map(put));
      await put({ ...pointerKey(connectionId), selectionRevision });
      return selectionRevision;
    },
    async clear() {
      await Promise.all([...partitions].map(async partition => {
        const { Items } = await documents.send(new QueryCommand({
          TableName: TABLE, ConsistentRead: true, KeyConditionExpression: '#partition = :partition',
          ExpressionAttributeNames: { '#partition': 'partition' }, ExpressionAttributeValues: { ':partition': partition }
        }));
        await Promise.all(Items.map(({ item }) => documents.send(new DeleteCommand({ TableName: TABLE, Key: { partition, item } }))));
      }));
      documents.destroy();
    }
  };
}

export async function startHostedStand({ reportToolsEnabled = true } = {}) {
  muteToolLogs();
  const table = developmentTable();
  const families = [];
  const answerAnyone = {};
  const logged = [];
  const secretToken = prefix => `${prefix}${randomBytes(32).toString('base64url')}`;
  const refusedChild = { status: 403, body: { error: 'Refused', code: 'MCP_CHILD_ACCESS_DENIED' } };

  async function answerFor(family, request) {
    const { method, path, body } = request;
    if (path === '/v1/children/me/all') return { body: { parentChildren: family.children, caregiverChildren: [] } };
    if (method === 'PUT' && path === '/v1/assistant-connection/selection') {
      if (!family.children.some(child => child.childId === body.childId)) return refusedChild;
      const selectionRevision = await table.select(family.connectionId, body.childId, body.expectedRevision);
      return selectionRevision ? { body: { selectionRevision } } : { status: 412, body: { error: 'Changed', code: 'SELECTION_CHANGED' } };
    }
    const shared = answerAnyone[`${method} ${path}`];
    if (shared) return { body: await shared(request) };
    const childId = family.children.map(child => child.childId).find(id => path.split('/').includes(id));
    if (!childId && path === '/v1/assistant-connection/report-guides') return undefined;
    if (!childId && path !== '/v1/product-feedback') return refusedChild;
    if (family.refusal) return family.refusal;
    if (path.includes('/journal/email-imports')) {
      if (childId !== family.imports.childId) return refusedChild;
      try {
        const { status, data, headers } = await family.imports.handle({ method, url: path, data: JSON.stringify(body) });
        return { status, body: data, headers };
      } catch {
        return 'no_reply';
      }
    }
    const answer = family.answers[`${method} ${path.replace(childId, ':childId')}`];
    if (answer === undefined) return undefined;
    return { body: typeof answer === 'function' ? answer(request) : answer };
  }

  const api = await startStandInApi(request => {
    if (request.path === '/v1/assistant-connection/exchange') {
      const family = families.find(candidate => candidate.accessToken === request.body.subjectToken);
      if (!family || family.ended) return { status: 401, body: { error: 'Refused', ...(family ? { approvalEnded: true } : {}) } };
      const { apiToken, connectionId, allowChanges, permissionVersion, timeZone } = family;
      return { body: { apiToken, expiresIn: 60, connectionId, assistant: 'claude', allowChanges, permissionVersion, timeZone } };
    }
    const family = families.find(candidate => request.authorization === `Bearer ${candidate.apiToken}`);
    if (!family || family.ended) return { status: 401, body: { error: 'Refused', code: 'ASSISTANT_CONNECTION_ENDED' } };
    return answerFor(family, request);
  });

  const config = {
    ...loadConfig({ CONNECT_BASE_URL: 'https://connect.example', VM_API_BASE_URL: api.url, EXCHANGE_SECRET_PARAMETER: '/vm/secrets/example', TOOL_STATE_TABLE: TABLE, REPORT_TOOLS_ENABLED: String(reportToolsEnabled) })
  };
  const secret = { current: async () => 'service-secret', refresh: async () => 'service-secret' };
  const stored = { tableName: TABLE, client: table.documents };
  const handle = createHostedHandler({
    config,
    exchange: createExchangeClient({ apiBaseUrl: config.apiBaseUrl, resource: config.resource, secret, httpsAgent: api.httpsAgent }),
    selectionStore: createSelectionStore(stored),
    importRows: createImportRows(stored),
    callStore: createCallStore(stored),
    httpsAgent: api.httpsAgent,
    log: record => logged.push(record)
  });

  const claude = (family, mode) => connectClaude(handle, () => family.accessToken, mode, RESOURCE);
  return {
    table,
    claude,
    answerAnyone,
    logged,
    childId: () => table.id('child'),
    family({ children, parentsAndGuardians = [], allowChanges = false, timeZone = null }) {
      const [child] = children;
      const family = {
        children: children.map(each => ({ nicknames: [], ...each })),
        accessToken: secretToken('vmc_at_'), apiToken: secretToken('vmc_dt_'), connectionId: table.id('connection'),
        allowChanges, permissionVersion: `permission-${randomUUID()}`, timeZone, ended: false, refusal: null, answers: {}
      };
      family.imports = new FakeImportApi({ childId: child.childId, parentsAndGuardians, permissionVersion: family.permissionVersion });
      families.push(family);
      return family;
    },
    async ask(family, name, args = {}, mode = 'auto') {
      const conversation = await claude(family, mode);
      try {
        const answer = await conversation.call(name, args);
        return answer.startsWith('{') ? JSON.parse(answer) : answer;
      } catch (error) {
        if (error instanceof ToolError) return error.message;
        throw error;
      } finally {
        await conversation.close();
      }
    },
    sent: family => api.requests.filter(request => request.authorization === `Bearer ${family.apiToken}`),
    forgetRequests() { api.requests.length = 0; },
    async stop() {
      await api.stop();
      await table.clear();
    }
  };
}
