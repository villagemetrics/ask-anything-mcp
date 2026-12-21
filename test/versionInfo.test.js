import { describe, it } from 'mocha';
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { GetVersionInfoTool } from '../src/tools/system/getVersionInfo.js';

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

describe('GetVersionInfoTool', function() {
  it('is offered as get_version_info and takes no arguments', function() {
    const definition = GetVersionInfoTool.definition;
    expect(definition).to.have.property('name', 'get_version_info');
    expect(definition.description).to.include('version');
    expect(definition.inputSchema.required).to.be.an('array').that.is.empty;
  });

  // The tools run on VillageMetrics' own servers for every family: the answer is the version
  // and nothing about the host, the process, the session or the API behind it.
  it('answers with the version and nothing about the host, process, session or API', async function() {
    const session = { userId: 'test-user-123', sessionId: 'test-session-456', selectedChildId: 'test-child-789' };
    const result = await new GetVersionInfoTool({}).execute({}, session);

    expect(result).to.deep.equal({ name: 'VillageMetrics tools', version: packageJson.version });
    const text = JSON.stringify(result);
    for (const leaked of ['test-user-123', 'test-session-456', 'test-child-789', process.version, process.cwd(), 'villagemetrics.com', 'npm']) {
      expect(text).to.not.include(leaked);
    }
  });
});
