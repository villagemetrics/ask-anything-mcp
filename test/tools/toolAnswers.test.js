// Every tool that reads a child's record, asked through its own execute, against the whole answer
// it must give (test/fixtures/toolAnswers.js). hosted/test/readTools.test.js asks for the same
// answers through the hosted function.
import { expect } from 'chai';
import { SessionManager } from '../../src/session/sessionManager.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { CHILD_NAME, LEAKED, TOOL_ANSWERS } from '../fixtures/toolAnswers.js';

const CHILD_ID = 'synthetic-child';

describe('Tool answers', function () {
  const zone = process.env.TZ;
  before(() => { process.env.TZ = 'UTC'; });
  after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

  /** The tool's answer, and the requests it made, with the API answering from `api`. */
  async function ask(tool, args, api) {
    const sessions = new SessionManager();
    const sessionId = sessions.createSession('synthetic-user');
    sessions.setSelectedChild(sessionId, CHILD_ID, CHILD_NAME);
    const registry = new ToolRegistry(sessions, { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token', readerTimeZone: null });
    const sent = [];
    const instance = Object.values(registry.toolInstances).find(each => each.constructor.definition.name === tool);
    instance.apiClient.client.defaults.adapter = async config => {
      const call = `${config.method.toUpperCase()} ${config.url.replace(CHILD_ID, ':childId')}`;
      sent.push({ call, params: config.params, body: config.data && JSON.parse(config.data) });
      if (!(call in api)) throw new Error(`Unexpected request: ${call}`);
      return { status: 200, statusText: 'OK', headers: {}, config, data: structuredClone(api[call]) };
    };
    // As the assistant receives it: a field with no value is not in the JSON.
    return { answer: JSON.parse(JSON.stringify(await registry.executeTool(tool, args, sessionId))), sent };
  }

  for (const { tool, args, api, query, body, answer } of TOOL_ANSWERS) {
    it(`AC-TOOLS-01, AC-BOUNDARY-06: ${tool} gives this answer and no other field`, async function () {
      const asked = await ask(tool, args, api);
      expect(asked.answer).to.deep.equal(answer);
      expect(asked.sent.map(({ call }) => call)).to.have.members(Object.keys(api));
      if (query) expect(Object.fromEntries(Object.entries(asked.sent[0].params).map(([name, value]) => [name, String(value)]))).to.deep.equal(query);
      if (body) expect(asked.sent[0].body).to.deep.equal(body);
      for (const detail of LEAKED) expect(JSON.stringify(asked.answer), detail).to.not.include(detail);
    });
  }
});
