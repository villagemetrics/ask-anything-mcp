// What the function does with a request before any tool runs, with the API's credential
// exchange stood in for. hosted/test/live/hostedToolsLiveApi.js runs the same handler against
// the real API and tables; these cases are the refusals that need no API at all.
//
//   npm run test:hosted
import { expect } from 'chai';
import { createHostedHandler } from '../src/httpHandler.js';
import { loadConfig, MAX_MESSAGE_BYTES } from '../src/config.js';
import { muteToolLogs } from '../../src/utils/logger.js';
import { albEvent, rpc, header, connectClaude } from './claudeStandIn.js';

muteToolLogs();

const ACCESS_TOKEN = `vmc_at_${'a'.repeat(43)}`;
const METADATA = 'https://connect.example/.well-known/oauth-protected-resource/mcp';
const ENDED = 'This VillageMetrics connection has ended. Choose Connect again in Claude.';
const config = loadConfig({
  CONNECT_BASE_URL: 'https://connect.example',
  VM_API_BASE_URL: 'https://api.example',
  EXCHANGE_SECRET_PARAMETER: '/vm/secrets/example',
  TOOL_STATE_TABLE: 'assistant_tool_state'
});
const granted = () => ({
  outcome: 'granted',
  grant: { apiToken: `vmc_dt_${'b'.repeat(43)}`, expiresAtEpochMs: Date.now() + 60_000, connectionId: 'connection-1', allowChanges: false, timeZone: null }
});

describe('Hosted tools: the HTTP boundary', function () {
  let exchanged;     // every credential the function tried to exchange
  let logged;        // every request record written
  let outcome;       // what the stand-in exchange answers

  const handle = (event, context) => createHostedHandler({
    config,
    exchange: async token => { exchanged.push(token); return outcome(); },
    selectionStore: {},
    log: record => logged.push(record)
  })(event, context);
  const withToken = { authorization: `Bearer ${ACCESS_TOKEN}` };

  beforeEach(function () {
    exchanged = [];
    logged = [];
    outcome = granted;
  });

  it('challenges a request with no credential before any protocol handling, naming where to sign in', async function () {
    for (const body of [
      rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude', version: '1' } }),
      rpc('server/discover'),
      rpc('tools/list'),
      rpc('tools/call', { name: 'list_children', arguments: {} }),
      'not json at all'
    ]) {
      const response = await handle(albEvent('POST', body));
      expect(response.statusCode).to.equal(401);
      expect(header(response, 'www-authenticate')).to.equal(`Bearer resource_metadata="${METADATA}"`);
      expect(JSON.parse(response.body)).to.deep.equal({ error: 'unauthorized' });
    }
    const get = await handle(albEvent('GET', null));
    expect(get.statusCode).to.equal(401);
    expect(header(get, 'www-authenticate')).to.equal(`Bearer resource_metadata="${METADATA}"`);
    expect(exchanged).to.deep.equal([]);
  });

  it('answers a credential that is not an access credential with invalid_token and never sends it to the API', async function () {
    for (const authorization of ['Bearer nonsense', `Bearer vmc_rt_${'a'.repeat(43)}`, `Bearer vmc_dt_${'a'.repeat(43)}`, `Basic ${ACCESS_TOKEN}`, 'Bearer', `Bearer ${ACCESS_TOKEN} extra`]) {
      const response = await handle(albEvent('POST', rpc('tools/list'), { authorization }));
      expect(response.statusCode, authorization).to.equal(401);
      expect(header(response, 'www-authenticate')).to.equal(`Bearer resource_metadata="${METADATA}", error="invalid_token"`);
    }
    expect(exchanged).to.deep.equal([]);
  });

  it('adds the ended description only when the API says the approval has ended', async function () {
    outcome = () => ({ outcome: 'invalid', approvalEnded: false });
    const unknown = await handle(albEvent('POST', rpc('tools/list'), withToken));
    expect(unknown.statusCode).to.equal(401);
    expect(header(unknown, 'www-authenticate')).to.equal(`Bearer resource_metadata="${METADATA}", error="invalid_token"`);
    expect(unknown.body).to.not.include('ended');

    outcome = () => ({ outcome: 'invalid', approvalEnded: true });
    const ended = await handle(albEvent('POST', rpc('tools/list'), withToken));
    expect(ended.statusCode).to.equal(401);
    expect(header(ended, 'www-authenticate')).to.equal(`Bearer resource_metadata="${METADATA}", error="invalid_token", error_description="${ENDED}"`);
    expect(JSON.parse(ended.body)).to.deep.equal({ error: 'invalid_token', error_description: ENDED });
    expect(logged.map(record => record.outcome)).to.deep.equal(['invalid_credential', 'approval_ended']);
  });

  it('answers 503 when the credential cannot be checked, and records a rejected service secret for the alarm', async function () {
    outcome = () => ({ outcome: 'unavailable' });
    const unavailable = await handle(albEvent('POST', rpc('tools/list'), withToken));
    outcome = () => ({ outcome: 'rejected' });
    const rejected = await handle(albEvent('POST', rpc('tools/list'), withToken));
    for (const response of [unavailable, rejected]) {
      expect(response.statusCode).to.equal(503);
      expect(header(response, 'retry-after')).to.equal('5');
      expect(header(response, 'www-authenticate')).to.equal(undefined);
      expect(response.body).to.not.include('tools');
    }
    // terraform/hosted-tools/alarms.tf alarms on exactly this value.
    expect(logged.map(record => record.outcome)).to.deep.equal(['exchange_unavailable', 'service_identity_rejected']);
  });

  it('challenges, so Claude renews, when the API credential would not outlast the work', async function () {
    outcome = () => ({ ...granted(), grant: { ...granted().grant, expiresAtEpochMs: Date.now() + 40_000 } });
    const response = await handle(albEvent('POST', rpc('tools/list'), withToken));
    expect(response.statusCode).to.equal(401);
    expect(header(response, 'www-authenticate')).to.equal(`Bearer resource_metadata="${METADATA}", error="invalid_token"`);
    expect(logged[0].outcome).to.equal('credential_expiring');
  });

  it('refuses a browser origin, a repeated security header and another path before looking at the credential', async function () {
    const origin = await handle(albEvent('POST', rpc('tools/list'), { ...withToken, origin: 'https://claude.ai' }));
    expect(origin.statusCode).to.equal(403);
    for (const repeated of ['authorization', 'origin', 'host', 'content-type', 'content-length', 'mcp-protocol-version', 'mcp-session-id', 'mcp-method', 'mcp-name']) {
      const response = await handle(albEvent('POST', rpc('tools/list'), { ...withToken, [repeated]: ['one', 'two'] }));
      expect(response.statusCode, repeated).to.equal(400);
    }
    expect((await handle(albEvent('POST', rpc('tools/list'), withToken, '/mcp/'))).statusCode).to.equal(404);
    expect(exchanged).to.deep.equal([]);
  });

  it('answers DELETE with 405 before the credential, and GET with 405 only after it', async function () {
    for (const method of ['DELETE', 'PUT', 'OPTIONS']) {
      const response = await handle(albEvent(method, null, {}));
      expect(response.statusCode, method).to.equal(405);
      expect(header(response, 'allow')).to.equal('POST');
    }
    expect(exchanged).to.deep.equal([]);
    const get = await handle(albEvent('GET', null, withToken));
    expect(get.statusCode).to.equal(405);
    expect(header(get, 'allow')).to.equal('POST');
    expect(exchanged).to.deep.equal([ACCESS_TOKEN]);
  });

  it('refuses a body over 900,000 bytes, whole, and a body that is not JSON', async function () {
    const large = JSON.stringify(rpc('tools/call', { name: 'submit_product_feedback', arguments: { feedbackText: 'é'.repeat(MAX_MESSAGE_BYTES / 2) } }));
    expect(Buffer.byteLength(large)).to.be.greaterThan(MAX_MESSAGE_BYTES);
    const tooLarge = await handle(albEvent('POST', large, withToken));
    expect(tooLarge.statusCode).to.equal(413);
    expect(exchanged).to.deep.equal([]);

    const base64 = { ...albEvent('POST', null, withToken), body: Buffer.from(JSON.stringify(rpc('tools/list'))).toString('base64'), isBase64Encoded: true };
    expect((await handle(base64)).statusCode).to.equal(200);
    expect((await handle(albEvent('POST', '<tools/>', { ...withToken, 'content-type': 'text/xml' }))).statusCode).to.equal(415);
  });

  it('refuses to serve when the load balancer does not send multi-value headers', async function () {
    const event = albEvent('POST', rpc('tools/list'), withToken);
    const response = await handle({ ...event, multiValueHeaders: undefined, headers: { authorization: withToken.authorization } });
    expect(response.statusCode).to.equal(500);
    expect(exchanged).to.deep.equal([]);
  });

  for (const mode of ['legacy', 'auto']) {
    it(`serves the ${mode === 'legacy' ? 'earlier' : '2026-07-28'} protocol without a session, and never shows a handler Claude's credential`, async function () {
      const claude = await connectClaude(handle, () => ACCESS_TOKEN, mode, 'https://connect.example/mcp');
      const tools = await claude.tools();
      expect(tools.map(tool => tool.name)).to.include.members(['list_children', 'select_child', 'get_product_help', 'submit_product_feedback']);
      expect(JSON.parse(await claude.call('get_version_info'))).to.have.keys(['name', 'version']);
      await claude.close();

      // The earlier protocol's client also asks for a notification stream, which is not offered.
      const statuses = [...new Set(logged.map(record => `${record.method} ${record.status}`))].sort();
      expect(statuses).to.deep.equal(mode === 'legacy' ? ['GET 405', 'POST 200', 'POST 202'] : ['POST 200']);
      expect(logged.some(record => record.era === (mode === 'legacy' ? 'legacy' : 'modern') && record.tool === 'get_version_info' && record.toolOutcome === 'ok')).to.equal(true);
      // What is written about a request: counts, sizes and outcomes only.
      for (const record of logged) {
        expect(Object.keys(record)).to.have.members(Object.keys(record).filter(key =>
          ['method', 'status', 'outcome', 'era', 'rpc', 'tool', 'toolOutcome', 'durationMs', 'requestBytes', 'responseBytes'].includes(key)));
        expect(JSON.stringify(record)).to.not.include(ACCESS_TOKEN).and.not.include('vmc_dt_').and.not.include('connection-1');
      }
    });
  }

  it('does not start without its settings', function () {
    const env = { CONNECT_BASE_URL: 'https://connect.example', VM_API_BASE_URL: 'https://api.example', EXCHANGE_SECRET_PARAMETER: '/p', TOOL_STATE_TABLE: 't' };
    for (const name of Object.keys(env)) expect(() => loadConfig({ ...env, [name]: undefined }), name).to.throw(name);
    expect(() => loadConfig({ ...env, VM_API_BASE_URL: 'http://api.example' })).to.throw('https');
    expect(() => loadConfig({ ...env, CONNECT_BASE_URL: 'https://connect.example/mcp' })).to.throw('origin');
  });
});
