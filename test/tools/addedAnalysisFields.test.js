// The tools answer from the analysis results the same way with or without the fields that only the app's
// Analysis screens read (product repo, Analysis Redesign, AC-KEEP-03). The results are a made-up family's, from
// the real analyzers: analysis-job-processor's test/helpers/writeMadeUpResults.js writes the file.
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { SessionManager } from '../../src/session/sessionManager.js';
import { ToolRegistry } from '../../src/tools/registry.js';

const RESULTS = JSON.parse(readFileSync(new URL('../fixtures/made-up-analysis-results.json', import.meta.url), 'utf8'));
const ADDED = new Set(['scoredDays', 'previousScoredDays', 'lastScoredDay', 'standoutHashtags', 'recordedBy', 'dailyScoresBefore', 'scoredCombinations',
  'colorOrder', 'ratedDays', 'previousRatedDays', 'journaledDays', 'daysWithHashtag', 'alwaysHard', 'category', 'standing', 'headlineHashtags', 'entryTotals', 'frequencyGroups']);

const RANGE = { timeRange: 'last_30_days' };
// Each tool, what it is asked, and something from the family's results that its answer has to hold
const ASKED = [
  ['get_overview_analysis', RANGE, 'Playground'],
  ['get_behavior_analysis', RANGE, 'Stayed calm'],
  ['get_medication_analysis', RANGE, 'Zetamine'],
  ['get_medication_detailed_analysis', { cocktailId: RESULTS.medications.analysisData.medicationEffectiveness.cocktails[0].cocktailId }, 'Tantrum'],
  ['list_notable_journal_entries', RANGE, 'Title of entry'],
  ...[['Incident', 'Tantrum'], ['BehaviorConcept', 'NonCompliance'], ['RootCause', 'PoorSleep']].map(([hashtagType, held]) =>
    ['get_hashtag_analysis', { ...RANGE, hashtagType, includeExamples: true }, held])
];

describe('Analysis fields added for the app', function () {
  /** A tool's answer when the API gives `results`, and the names of the results it read. */
  async function ask(tool, args, results) {
    const sessions = new SessionManager();
    const sessionId = sessions.createSession('synthetic-user');
    sessions.setSelectedChild(sessionId, 'synthetic-child', 'Maya');
    const registry = new ToolRegistry(sessions, { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token', readerTimeZone: 'America/New_York' });
    const instance = Object.values(registry.toolInstances).find(each => each.constructor.definition.name === tool);
    const read = [];
    instance.apiClient.client.defaults.adapter = async config => {
      const type = config.url.split('/').at(-1);
      const respond = data => ({ status: 200, statusText: 'OK', headers: {}, config, data });
      if (type === 'goals') return respond([]); // The family's goal list, which is not an analysis result
      if (!(type in results)) throw new Error(`Unexpected request: ${config.url}`);
      read.push(type);
      return respond(structuredClone(results[type]));
    };
    return { answer: await registry.executeTool(tool, args, sessionId), read };
  }

  it('change no tool\'s answer', async function () {
    const removed = new Set();
    const before = JSON.parse(JSON.stringify(RESULTS), (name, value) => {
      if (!ADDED.has(name)) return value;
      removed.add(name);
      return undefined;
    });
    expect([...removed]).to.have.members([...ADDED]);

    const read = [];
    for (const [tool, args, held] of ASKED) {
      const now = await ask(tool, args, RESULTS);
      expect(JSON.stringify(now.answer), tool).to.include(held);
      expect(now.answer, tool).to.deep.equal((await ask(tool, args, before)).answer);
      read.push(...now.read);
    }
    expect([...new Set(read)]).to.have.members(Object.keys(RESULTS));
  });
});
