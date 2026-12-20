// AC-FIND-01: the stdio server a parent's assistant runs (src/index.js, the package's bin)
// offers the email import tools for a parent's own MCP token, and never for the system token.
// The server is started as a parent's host starts it and asked for its tools over MCP. The
// only VillageMetrics call it makes at startup, the token check (GET /v1/profile/me), is
// answered by a local HTTPS stub (the server accepts only HTTPS) with a certificate made for
// the run; the import tools themselves call nothing until used.
import { expect } from 'chai';
import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { EMAIL_IMPORT_TOOL_NAMES } from '../../src/emailImport/index.js';

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOKEN = 'vm_mcp_synthetic_token_for_server_registration';

describe('Email import tools on the stdio server', function () {
  this.timeout(30000);

  let profileUserId;
  let api;
  let apiUrl;
  let fakeBin;
  let certificatePath;

  before(async function () {
    fakeBin = mkdtempSync(join(tmpdir(), 'mcp-registration-'));
    const keyPath = join(fakeBin, 'key.pem');
    certificatePath = join(fakeBin, 'cert.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyPath, '-out', certificatePath], { stdio: 'ignore' });
    api = createServer({ key: readFileSync(keyPath), cert: readFileSync(certificatePath) }, (request, response) => {
      response.setHeader('Content-Type', 'application/json');
      if (request.method === 'GET' && request.url === '/v1/profile/me' && request.headers.authorization === `Bearer ${TOKEN}`) {
        return response.end(JSON.stringify({ userId: profileUserId, email: 'parent@family.example' }));
      }
      response.statusCode = 404;
      response.end('{}');
    });
    await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
    apiUrl = `https://127.0.0.1:${api.address().port}`;
    // The server's auto-updater may run `npm install -g` when a newer version is published.
    // An `npm` that does nothing stands first on the server's PATH, so no test run installs anything.
    writeFileSync(join(fakeBin, 'npm'), '#!/bin/sh\nexit 1\n');
    chmodSync(join(fakeBin, 'npm'), 0o755);
  });

  after(function () {
    api.close();
    rmSync(fakeBin, { recursive: true, force: true });
  });

  async function toolsFor(userId) {
    profileUserId = userId;
    const client = new Client({ name: 'server-registration-test', version: '1.0.0' }, { capabilities: {} });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(projectRoot, 'src', 'index.js')],
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, VM_MCP_TOKEN: TOKEN, VM_API_BASE_URL: apiUrl,
        NODE_EXTRA_CA_CERTS: certificatePath,
        TZ: 'America/New_York', VM_LOG_LEVEL: 'error' }
    }));
    try {
      return (await client.request({ method: 'tools/list' }, ListToolsResultSchema)).tools;
    } finally {
      await client.close();
    }
  }

  it('lists the four import tools, each with its binding rule, for a parent\'s token', async function () {
    const tools = await toolsFor('u-parent');
    const names = tools.map(tool => tool.name);
    expect(names).to.include('list_children');
    expect(names).to.include.members(EMAIL_IMPORT_TOOL_NAMES);
    const begin = tools.find(tool => tool.name === 'begin_email_import');
    expect(begin.description).to.match(/^BINDING RULE: call this only when the parent has asked, in their own message in this conversation, to add emails to the journal\./);
  });

  it('lists none of them for the system token', async function () {
    const names = (await toolsFor('system')).map(tool => tool.name);
    expect(names).to.include('list_children');
    expect(names.filter(name => EMAIL_IMPORT_TOOL_NAMES.includes(name))).to.deep.equal([]);
  });
});
