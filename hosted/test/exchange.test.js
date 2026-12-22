// The function's own credential exchange inside the function, with the API stood in for by a
// local HTTPS server (the tools call nothing else). What the API really answers is pinned in the api repository, by
// test/remote-ai-access-email-import.test.js ("tells the hosted tools at once…").
//
//   npm run test:hosted
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'chai';
import { createHostedHandler } from '../src/httpHandler.js';
import { createExchangeClient } from '../src/exchange.js';
import { loadConfig } from '../src/config.js';
import { muteToolLogs } from '../../src/utils/logger.js';
import { connectClaude } from './claudeStandIn.js';
import { MemoryCallStore } from './memoryCallStore.js';
import { MemoryImportRows } from '../../test/emailImport/memoryImportRows.js';

muteToolLogs();

const ACCESS_TOKEN = `vmc_at_${'a'.repeat(43)}`;
const API_TOKEN = `vmc_dt_${'b'.repeat(43)}`;
const CHILD = { childId: 'child-1', fullName: 'Robin Example', preferredName: 'Robin' };
const ZONE = 'America/Denver';

/** A certificate for 127.0.0.1, made for this run and kept only in memory. */
function localCertificate() {
  const directory = mkdtempSync(join(tmpdir(), 'exchange-test-'));
  const [key, cert] = ['key.pem', 'cert.pem'].map(name => join(directory, name));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1',
      '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'pipe' });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(directory, { recursive: true });
  }
}

describe('Hosted tools: what the credential exchange tells the tools', function () {
  let api;
  let allowChanges;   // what the API says this approval may do
  let asked;          // every request the API received
  let handle;

  before(async function () {
    const certificate = localCertificate();
    const httpsAgent = new https.Agent({ ca: certificate.cert });
    const importRows = new MemoryImportRows();
    const answers = {
      'POST /v1/assistant-connection/exchange': () => ({ apiToken: API_TOKEN, expiresIn: 60, connectionId: 'connection-1', assistant: 'claude', allowChanges, permissionVersion: 'pv-1', timeZone: ZONE }),
      'GET /v1/children/me/all': () => ({ parentChildren: [CHILD], caregiverChildren: [] }),
      [`POST /v1/children/${CHILD.childId}/journal/email-imports/check`]: () => ({ results: [], permissionVersion: 'pv-1', parentsAndGuardians: [{ name: 'Pat Example', address: 'pat@example.com' }] }),
      'PUT /v1/assistant-connection/selection': () => { importRows.select('connection-1', CHILD.childId); return {}; }
    };
    api = https.createServer(certificate, (req, res) => {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const call = `${req.method} ${req.url}`;
        asked.push({ call, authorization: req.headers.authorization, body: body ? JSON.parse(body) : undefined });
        res.writeHead(answers[call] ? 200 : 404, { 'content-type': 'application/json' });
        res.end(JSON.stringify(answers[call] ? answers[call]() : { error: 'Not found' }));
      });
    });
    await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
    const config = {
      ...loadConfig({
        CONNECT_BASE_URL: 'https://connect.example', VM_API_BASE_URL: 'https://api.example',
        EXCHANGE_SECRET_PARAMETER: '/vm/secrets/example', TOOL_STATE_TABLE: 'assistant_tool_state'
      }),
      apiBaseUrl: `https://127.0.0.1:${api.address().port}`
    };
    const secret = { current: async () => 'service-secret', refresh: async () => 'service-secret' };
    handle = createHostedHandler({
      config,
      exchange: createExchangeClient({ apiBaseUrl: config.apiBaseUrl, resource: config.resource, secret, httpsAgent }),
      selectionStore: { readPointer: async () => null },
      importRows,
      callStore: new MemoryCallStore(),
      httpsAgent,
      log: () => {}
    });
  });

  after(() => new Promise(resolve => api.close(resolve)));

  const beginImport = async () => {
    asked = [];
    const claude = await connectClaude(handle, () => ACCESS_TOKEN, 'auto', 'https://connect.example/mcp');
    try {
      return JSON.parse(await claude.call('begin_email_import', { childId: CHILD.childId }));
    } finally {
      await claude.close();
    }
  };

  it('AC-IMPORT-02: lets Claude make changes when the approval allows them, and not otherwise', async function () {
    allowChanges = true;
    const started = await beginImport();
    expect(started).to.include({ started: true, child: 'Robin', timeZone: ZONE });
    expect(asked[0]).to.deep.equal({
      call: 'POST /v1/assistant-connection/exchange',
      authorization: `Basic ${Buffer.from('hosted-tools:service-secret').toString('base64')}`,
      body: { subjectToken: ACCESS_TOKEN, resource: 'https://connect.example/mcp' }
    });

    allowChanges = false;
    const refused = await beginImport();
    expect(refused).to.include({ started: false, reason: 'MCP_CHANGES_DISABLED' });
    expect(new Set(asked.map(request => request.call))).to.deep.equal(new Set(['POST /v1/assistant-connection/exchange']));
  });
});
