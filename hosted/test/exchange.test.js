// The function's own credential exchange inside the function, with the API stood in for by a
// local HTTPS server (the tools call nothing else). What the API really answers is pinned in the
// api repository: for an approval in force by test/remote-ai-access-email-import.test.js ("tells the
// hosted tools at once…"), for one that has ended by test/remote-ai-access-delegated-access.test.js.
//
//   npm run test:hosted
import { expect } from 'chai';
import { createHostedHandler } from '../src/httpHandler.js';
import { createExchangeClient } from '../src/exchange.js';
import { loadConfig } from '../src/config.js';
import { muteToolLogs } from '../../src/utils/logger.js';
import { albEvent, connectClaude, header, rpc } from './claudeStandIn.js';
import { startStandInApi } from './standInApi.js';
import { MemoryCallStore } from './memoryCallStore.js';
import { MemoryImportRows } from '../../test/emailImport/memoryImportRows.js';

muteToolLogs();

const ACCESS_TOKEN = `vmc_at_${'a'.repeat(43)}`;
const API_TOKEN = `vmc_dt_${'b'.repeat(43)}`;
const CHILD = { childId: 'child-1', fullName: 'Robin Example', preferredName: 'Robin', nicknames: [] };
const ZONE = 'America/Denver';
const ADDRESS = 'https://connect.example/mcp';
const EXCHANGE = 'POST /v1/assistant-connection/exchange';
const CHALLENGE = 'Bearer resource_metadata="https://connect.example/.well-known/oauth-protected-resource/mcp", error="invalid_token"';
const ENDED = 'This VillageMetrics connection has ended. Choose Connect again in Claude.';

describe('Hosted tools: what the credential exchange tells the tools', function () {
  let api;
  let allowChanges;   // what the API says this approval may do
  let exchanged;      // what the API answers the exchange, in place of a working approval
  let handle;

  const calls = () => api.requests.map(({ method, path }) => `${method} ${path}`);

  before(async function () {
    const importRows = new MemoryImportRows();
    const answers = {
      [EXCHANGE]: () => exchanged || { body: { apiToken: API_TOKEN, expiresIn: 60, connectionId: 'connection-1', assistant: 'claude', allowChanges, permissionVersion: 'pv-1', timeZone: ZONE } },
      'GET /v1/children/me/all': () => ({ body: { parentChildren: [CHILD], caregiverChildren: [] } }),
      [`POST /v1/children/${CHILD.childId}/journal/email-imports/check`]: () => ({ body: { results: [], permissionVersion: 'pv-1', parentsAndGuardians: [{ name: 'Pat Example', address: 'pat@example.com' }] } }),
      'PUT /v1/assistant-connection/selection': () => { importRows.select('connection-1', CHILD.childId); return { body: {} }; }
    };
    api = await startStandInApi(({ method, path }) => answers[`${method} ${path}`]?.());
    const config = loadConfig({
      CONNECT_BASE_URL: 'https://connect.example', VM_API_BASE_URL: api.url,
      EXCHANGE_SECRET_PARAMETER: '/vm/secrets/example', TOOL_STATE_TABLE: 'assistant_tool_state', REPORT_TOOLS_ENABLED: 'false'
    });
    const secret = { current: async () => 'service-secret', refresh: async () => 'service-secret' };
    handle = createHostedHandler({
      config,
      exchange: createExchangeClient({ apiBaseUrl: config.apiBaseUrl, resource: config.resource, secret, httpsAgent: api.httpsAgent }),
      selectionStore: { readPointer: async () => null },
      importRows,
      callStore: new MemoryCallStore(),
      httpsAgent: api.httpsAgent,
      log: () => {}
    });
  });

  after(() => api.stop());

  beforeEach(function () {
    allowChanges = false;
    exchanged = undefined;
    api.requests.length = 0;
  });

  const conversation = async (mode, work) => {
    const claude = await connectClaude(handle, () => ACCESS_TOKEN, mode, ADDRESS);
    try {
      return await work(claude);
    } finally {
      await claude.close();
    }
  };
  const beginImport = () => {
    api.requests.length = 0;
    return conversation('auto', async claude => JSON.parse(await claude.call('begin_email_import', { childId: CHILD.childId })));
  };
  const post = body => handle(albEvent('POST', body, { authorization: `Bearer ${ACCESS_TOKEN}` }));

  it('AC-IMPORT-02: lets Claude make changes when the approval allows them, and not otherwise', async function () {
    allowChanges = true;
    const started = await beginImport();
    expect(started).to.include({ started: true, child: 'Robin', timeZone: ZONE });
    expect(api.requests[0]).to.deep.equal({
      method: 'POST', path: '/v1/assistant-connection/exchange', query: {},
      authorization: `Basic ${Buffer.from('hosted-tools:service-secret').toString('base64')}`,
      body: { subjectToken: ACCESS_TOKEN, resource: ADDRESS }
    });

    allowChanges = false;
    const refused = await beginImport();
    expect(refused).to.include({ started: false, reason: 'MCP_CHANGES_DISABLED' });
    expect(new Set(calls())).to.deep.equal(new Set([EXCHANGE]));
  });

  for (const mode of ['legacy', 'auto']) {
    it(`AC-CONNECT-01: serves the tools at the address Claude signed in through, on the ${mode === 'legacy' ? 'earlier' : '2026-07-28'} protocol`, async function () {
      // Before the sign-in the same address only says where to sign in.
      const unsigned = await handle(albEvent('POST', rpc('tools/list')));
      expect(unsigned.statusCode).to.equal(401);
      expect(header(unsigned, 'www-authenticate')).to.equal(CHALLENGE.replace(', error="invalid_token"', ''));
      expect(api.requests).to.deep.equal([]);

      await conversation(mode, async claude => {
        expect((await claude.tools()).map(tool => tool.name)).to.include.members(['list_children', 'select_child', 'search_journal_entries']);
        expect(JSON.parse(await claude.call('list_children')).children).to.deep.equal([{ ...CHILD, relationship: 'parent' }]);
      });
      // Claude's own credential goes to the exchange alone; the tools read with the API's.
      const reads = api.requests.filter(({ path }) => path !== '/v1/assistant-connection/exchange');
      expect(reads.map(({ method, path, authorization }) => [`${method} ${path}`, authorization])).to.deep.equal([['GET /v1/children/me/all', `Bearer ${API_TOKEN}`]]);
    });
  }

  it('AC-BOUNDARY-03: tells Claude the connection has ended when the API says the approval has, and reads nothing', async function () {
    const requests = [rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude', version: '1' } }), rpc('tools/list'), rpc('tools/call', { name: 'list_children', arguments: {} })];
    exchanged = { status: 401, body: { error: 'Invalid credential', approvalEnded: true } };
    for (const body of requests) {
      const response = await post(body);
      expect(response.statusCode, body.method).to.equal(401);
      expect(header(response, 'www-authenticate'), body.method).to.equal(`${CHALLENGE}, error_description="${ENDED}"`);
      expect(JSON.parse(response.body), body.method).to.deep.equal({ error: 'invalid_token', error_description: ENDED });
    }
    // An unknown or expired credential is refused too, without saying that anything ended.
    exchanged = { status: 401, body: { error: 'Invalid credential' } };
    const unknown = await post(requests[2]);
    expect(unknown.statusCode).to.equal(401);
    expect(header(unknown, 'www-authenticate')).to.equal(CHALLENGE);
    expect(JSON.parse(unknown.body)).to.deep.equal({ error: 'invalid_token' });
    expect(calls()).to.deep.equal(Array(4).fill(EXCHANGE));
  });

  it('AC-BOUNDARY-03: reads nothing and calls nothing ended when the API cannot say whether the approval is in force', async function () {
    for (const answer of [{ status: 503, body: { error: 'Unavailable' } }, 'no_reply', { status: 200, body: {} }]) {
      exchanged = answer;
      const response = await post(rpc('tools/call', { name: 'list_children', arguments: {} }));
      expect(response.statusCode).to.equal(503);
      expect(header(response, 'retry-after')).to.equal('5');
      expect(header(response, 'www-authenticate')).to.equal(undefined);
      expect(JSON.parse(response.body)).to.deep.equal({ error: 'temporarily_unavailable' });
    }
    expect(calls()).to.deep.equal(Array(3).fill(EXCHANGE));
  });
});
