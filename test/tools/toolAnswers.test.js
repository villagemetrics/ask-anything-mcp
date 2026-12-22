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

  it('AC-TOOLS-01: list_journal_entries shows the first 100 entries and says how many there are', async function () {
    const items = Array.from({ length: 101 }, (_, index) => ({ type: 'journalentry', journalEntryId: `entry-${index}`, epoch: 1764633600 - index * 86400, userName: 'Dana Cole', shortTitle: `Day ${index}`, summary: '' }));
    const list = async count => (await ask('list_journal_entries', {}, { 'GET /v1/feed/:childId': { items: items.slice(0, count), nextOffset: 50 } }));

    const { answer: long, sent } = await list(101);
    expect(sent[0].params).to.deep.equal({ limit: 50, offset: 0 });
    expect(long.results.map(entry => entry.journalEntryId)).to.deep.equal(items.slice(0, 100).map(entry => entry.journalEntryId));
    expect(long).to.include({
      truncated: true, totalFound: 101, hasMore: true, nextOffset: 50, timeRange: 'last_30_days',
      message: 'Found 101 entries for last_30_days. Showing first 100. Consider using a shorter timeRange for complete results.',
      note: 'Showing the 50 most recent journal entries (feed-based, chronological order).'
    });
    const { answer: whole } = await list(100);
    expect(whole.results).to.have.length(100);
    expect(whole).to.not.have.any.keys('truncated', 'totalFound');
    expect(whole.message).to.equal('Found 100 entries for last_30_days.');
  });
});
