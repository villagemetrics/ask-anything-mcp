// The package's command used to run the VillageMetrics tools on a parent's computer with a
// personal token. Now it starts nothing: it says how to connect Claude and exits with an error,
// whatever an old setup still passes it (AC-RETIRE-02, AC-TELL-01).
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const COMMAND = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const LIST_TOOLS = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n';

describe('The package command', function () {
  // Words that would describe the old way to connect.
  const OLD_WAY = /install|\btokens?\b|vm_mcp_|npx|\bnpm\b|configuration|config\b|mcpServers|\.json\b/i;

  for (const [setup, token] of [['no token', undefined], ['a personal token', 'vm_mcp_a1b2_c3d4_e5f6_g7h8']]) {
    it(`starts no server and says how to connect Claude, run with ${setup}`, function () {
      const { VM_MCP_TOKEN, ...env } = process.env;
      if (token) env.VM_MCP_TOKEN = token;
      const run = spawnSync(process.execPath, [COMMAND], { input: LIST_TOOLS, env, encoding: 'utf8', timeout: 10000 });

      expect(run.status).to.equal(1);
      // An assistant's host reads answers from standard output: nothing answers it.
      expect(run.stdout).to.equal('');
      expect(run.stderr).to.include('https://connect.villagemetrics.com/mcp').and.include('Settings, then AI Tool Access');
      expect(run.stderr).to.include('sign in').and.include('tick the box to consent, and choose Allow').and.include('nothing to install');
      expect(run.stderr).to.not.match(/npx|npm|restart|generate|VM_MCP_TOKEN|vm_mcp_/i);
      // It speaks of a program, a token or a configuration file only to say there is none now.
      const denials = ['the token this setup used no longer works', 'There is nothing to install, and no token or configuration file.'];
      for (const denial of denials) expect(run.stderr).to.include(denial);
      expect(denials.reduce((text, denial) => text.replace(denial, ''), run.stderr)).to.not.match(OLD_WAY);
    });
  }

  // What each document says to do to connect, in order. The old way's words are looked for in
  // all that a parent reads. `without` is the text that may use those words: it
  // says there is nothing to install, or is about something other than connecting Claude.
  const ADDRESS = 'https://connect.villagemetrics.com/mcp';
  const DOCUMENTS = {
    'README.md': {
      steps: [`adding \`${ADDRESS}\` in Claude`, 'signing in to VillageMetrics', 'and approving'],
      without: ['There is nothing to install, and no token or configuration file.', /\n## Usage Modes\n[^]*$/]
    },
    'QUICK_START.md': {
      steps: ['add a custom connector with this address', ADDRESS, 'Choose **Connect**', 'Enter the email address you use for VillageMetrics, then the code we send you', 'tick the box to consent, and choose **Allow**'],
      without: ['There is no program to install, no token to create and no configuration file to edit.', /\n## If you set this up before\n[^]*$/]
    },
    'CLAUDE_DESKTOP_GUIDE.md': {
      steps: [`add \`${ADDRESS}\` in Claude`, 'sign in to VillageMetrics', 'and approve'],
      without: ['There is no program to install, no token and no configuration file.']
    }
  };
  for (const [document, { steps, without }] of Object.entries(DOCUMENTS)) {
    it(`${document} describes adding the address, signing in and approving, and no other way to connect (AC-TELL-01)`, function () {
      let text = readFileSync(new URL(`../../${document}`, import.meta.url), 'utf8');
      expect(text).to.not.match(/npx|mcpServers|claude_desktop_config|VM_MCP_TOKEN|generate (a|your) token/i);
      for (const allowed of without) {
        const rest = text.replace(allowed, '');
        expect(rest, `${document} still has ${allowed}`).to.not.equal(text);
        text = rest;
      }
      expect(text).to.not.match(OLD_WAY);
      const places = steps.map(step => text.indexOf(step));
      expect(places, steps.join(' | ')).to.not.include(-1);
      expect(places).to.deep.equal([...places].sort((a, b) => a - b));
    });
  }
});
