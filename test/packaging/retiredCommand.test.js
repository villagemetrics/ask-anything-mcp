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
  for (const [setup, token] of [['no token', undefined], ['a personal token', 'vm_mcp_a1b2_c3d4_e5f6_g7h8']]) {
    it(`starts no server and says how to connect Claude, run with ${setup}`, function () {
      const { VM_MCP_TOKEN, ...env } = process.env;
      if (token) env.VM_MCP_TOKEN = token;
      const run = spawnSync(process.execPath, [COMMAND], { input: LIST_TOOLS, env, encoding: 'utf8', timeout: 10000 });

      expect(run.status).to.equal(1);
      // An assistant's host reads answers from standard output: nothing answers it.
      expect(run.stdout).to.equal('');
      expect(run.stderr).to.include('https://connect.villagemetrics.com/mcp').and.include('Settings, then AI Tool Access');
      expect(run.stderr).to.include('sign in').and.include('choose Allow').and.include('nothing to install');
      expect(run.stderr).to.not.match(/npx|npm|restart|generate|VM_MCP_TOKEN|vm_mcp_/i);
    });
  }

  for (const document of ['README.md', 'QUICK_START.md', 'CLAUDE_DESKTOP_GUIDE.md']) {
    it(`${document} describes adding the address, signing in and approving, and no other way to connect`, function () {
      const text = readFileSync(new URL(`../../${document}`, import.meta.url), 'utf8');
      expect(text).to.include('https://connect.villagemetrics.com/mcp').and.match(/sign(ing)? in/i).and.match(/approv/i);
      expect(text).to.not.match(/npx|mcpServers|claude_desktop_config|VM_MCP_TOKEN|generate (a|your) token/i);
    });
  }
});
