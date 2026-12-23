// How the analysis tools shorten a long answer, say what was left out, and explain a missing number, on
// results in the shape analysis-job-processor stores them. Whole answers to usual results are in
// test/fixtures/toolAnswers.js.
import { expect } from 'chai';
import { SessionManager } from '../../src/session/sessionManager.js';
import { ToolRegistry } from '../../src/tools/registry.js';

const YEAR = { timeRange: 'last_365_days' };
const MAX_ANSWER_CHARACTERS = 80_000;
const SUMMARY = 'word '.repeat(200); // 1,000 characters
const TITLE = 'A title as long as the ones the journal gives its entries';

/** Asks a tool with the API answering every request with `data`: the answer, and the text the assistant is sent. */
async function ask(tool, args, data) {
  const sessions = new SessionManager();
  const sessionId = sessions.createSession('synthetic-user');
  sessions.setSelectedChild(sessionId, 'synthetic-child', 'Maya');
  const registry = new ToolRegistry(sessions, { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token', readerTimeZone: 'America/New_York' });
  const instance = Object.values(registry.toolInstances).find(each => each.constructor.definition.name === tool);
  instance.apiClient.client.defaults.adapter = async config => ({ status: 200, statusText: 'OK', headers: {}, config, data: structuredClone(data) });
  const answer = await registry.executeTool(tool, args, sessionId);
  return { answer, text: JSON.stringify(answer, null, 2) }; // As hosted/src/toolServer.js sends it
}
const refusal = (tool, args) => ask(tool, args, {}).then(() => null, error => error.message);

const id = index => `journal_entry_${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`;
const dateOf = index => new Date(Date.UTC(2026, 11, 20) - Math.floor(index / 3) * 86400000).toISOString().slice(0, 10);

/** A year of 1,000 notable entries, three a day, the newest of them also a key moment, and 1,000 hashtags of one type. */
const busyYear = {
  analysisMeta: { dateRange: { startDate: '2025-12-21', endDate: '2026-12-20' } },
  analysisData: {
    journalStats: { totalEntries: 1000 },
    keyMoments: [0, 1].map(index => ({ id: id(index), date: dateOf(index), title: `Key moment ${index}`, summary: `Key ${index} ${SUMMARY}`, behaviorScore: 3.4, keyMomentScore: 0.9, fullName: 'Ruth Thompson' })),
    journalEntries: Array.from({ length: 1000 }, (_, index) => ({ journalEntryId: id(index), date: dateOf(index), fullName: 'Ruth Thompson', results: {
      shortTitle: `${TITLE} ${index}`, summary: `${index} ${SUMMARY}`, inferredBehaviorScores: { overall: 3.4 }, keyMomentScore: 0.75, heartfeltScore: 0.81, funnyStoryScore: 0.81,
      cutenessScore: 0.81, turnaroundScore: 0.81, effectiveStrategiesScore: 0.81, crazyStoryScore: 0.81
    } })),
    hashtagsByType: [{ type: 'Activity', hashtags: Array.from({ length: 1000 }, (_, index) => ({ tag: `ActivityNumber${index}`, occurrences: Math.max(1, 300 - index), averageBehaviorScore: 3.1, percentageImpact: 4 })) }],
    hashtags: Array.from({ length: 1000 }, (_, index) => ({ tag: `ActivityNumber${index}`, overallAverageScore: 3, exampleEntries: [0, 1].map(n => ({ id: id(index + n), date: dateOf(index), title: TITLE, summary: SUMMARY, behaviorScore: 3.4, fullName: 'Ruth Thompson' })) }))
  }
};

// The analysis keeps entries in no order of its own: here the older ones come first
busyYear.analysisData.journalEntries.push(...busyYear.analysisData.journalEntries.splice(0, 501));

describe('Analysis answers', function () {
  it('AC-ENTRIES-01, AC-MORE-02: list_notable_journal_entries gives every notable entry once, by its own ID, a page at a time', async function () {
    const { answer: first } = await ask('list_notable_journal_entries', YEAR, busyYear);
    expect(first).to.include({ totalNotableEntries: 1000, showing: 20, hasMore: true, nextOffset: 20 });
    // Two key moments of one day are two entries, each with its key moment's title and all its badges
    expect(first.notableEntries.slice(0, 3).map(({ journalEntryId, title, summary }) => [journalEntryId, title, summary])).to.deep.equal([[id(0), 'Key moment 0', `Key 0 ${SUMMARY}`], [id(1), 'Key moment 1', `Key 1 ${SUMMARY}`], [id(2), `${TITLE} 2`, `2 ${SUMMARY}`]]);
    expect(first.notableEntries[0].badges).to.include({ keyMoment: 0.75, heartfelt: 0.81 });

    const seen = [];
    for (let offset = 0; offset !== undefined;) {
      const { answer } = await ask('list_notable_journal_entries', { ...YEAR, limit: 40, offset }, busyYear);
      seen.push(...answer.notableEntries.map(({ journalEntryId }) => journalEntryId));
      expect(answer.hasMore).to.equal(answer.nextOffset !== undefined);
      if (answer.hasMore) expect(answer.nextOffset).to.equal(seen.length);
      expect(seen.length).to.be.at.most(1000); // Or a tool that ignored offset would keep this going forever
      offset = answer.nextOffset;
    }
    expect(seen).to.deep.equal(Array.from({ length: 1000 }, (_, index) => id(index)));
  });

  it('AC-MORE-02: a range with nothing notable says so', async function () {
    const { answer } = await ask('list_notable_journal_entries', YEAR, { analysisData: { keyMoments: [], journalEntries: [] } });
    expect(answer).to.deep.include({ totalNotableEntries: 0, showing: 0, hasMore: false, notableEntries: [] });
  });

  it('AC-MORE-02: an entry qualifies by any one of the seven scores, above 0.7', async function () {
    const scores = ['keyMomentScore', 'heartfeltScore', 'funnyStoryScore', 'cutenessScore', 'turnaroundScore', 'effectiveStrategiesScore', 'crazyStoryScore'];
    const journalEntries = scores.flatMap(score => [0.71, 0.7].map(value => ({ journalEntryId: `${score} ${value}`, date: '2026-12-20', results: { [score]: value } })));
    const { answer } = await ask('list_notable_journal_entries', YEAR, { analysisData: { keyMoments: [], journalEntries } });
    expect(answer.notableEntries.map(({ journalEntryId }) => journalEntryId)).to.deep.equal(scores.map(score => `${score} 0.71`));
  });

  it('AC-MORE-04: get_hashtag_analysis gives the most frequent, says how many it left out, and gives more, fewer or examples when asked', async function () {
    const hashtags = ({ answer }) => answer.hashtagsByType[0].hashtags;
    const asked = args => ask('get_hashtag_analysis', { hashtagType: 'Activity', ...YEAR, ...args }, busyYear);
    const usual = await asked({});
    expect(usual.answer).to.include({ totalHashtags: 1000, showing: 20, hasMore: true, nextOffset: 20 });
    expect(hashtags(usual).map(({ tag }) => tag)).to.deep.equal(Array.from({ length: 20 }, (_, index) => `ActivityNumber${index}`));
    expect(usual.text).to.not.include('exampleJournalEntries');

    const more = await asked({ limit: 100, offset: 950 });
    expect(more.answer).to.include({ showing: 50, hasMore: false }).and.not.have.property('nextOffset');
    expect(hashtags(more).at(-1).tag).to.equal('ActivityNumber999');

    const common = await asked({ minOccurrences: 291 });
    expect(common.answer).to.include({ totalHashtags: 1000, minOccurrences: 291, hashtagsWithMinOccurrences: 10, showing: 10, hasMore: false });

    const [withExamples] = hashtags(await asked({ limit: 1, offset: 1, includeExamples: true }));
    expect(withExamples.exampleJournalEntries.map(({ journalEntryId }) => journalEntryId)).to.deep.equal([id(1), id(2)]);
  });

  it('AC-MORE-05: the largest answer of each list is small enough for the assistant to accept', async function () {
    const largest = [
      ['list_notable_journal_entries', { ...YEAR, limit: 40 }, busyYear],
      ['get_hashtag_analysis', { hashtagType: 'Activity', ...YEAR, limit: 100 }, busyYear],
      ['get_hashtag_analysis', { hashtagType: 'Activity', ...YEAR, limit: 20, includeExamples: true }, busyYear],
      ['list_journal_entries', { timeRange: 'last_60_days', limit: 40 }, { nextOffset: null, items: Array.from({ length: 1000 }, (_, index) => ({
        type: 'journalentry', journalEntryId: id(index), entryDate: new Date().toISOString().slice(0, 10), epoch: Date.now() / 1000, userName: 'Ruth Thompson', shortTitle: TITLE, summary: SUMMARY,
        detailScore: 0.9, keyMomentScore: 0.9, crisisIntensityScore: 0.9, effectiveStrategiesScore: 0.9 })) }]
    ];
    for (const [tool, args, data] of largest) {
      const { answer, text } = await ask(tool, args, data);
      expect(answer.showing, tool).to.equal(args.limit);
      expect(text.length, `${tool} ${JSON.stringify(args)}`).to.be.below(MAX_ANSWER_CHARACTERS);
    }
  });

  it('refuses a page it cannot give, saying what it can', async function () {
    const hashtagArgs = { hashtagType: 'Activity', ...YEAR };
    expect(await refusal('list_notable_journal_entries', { ...YEAR, limit: 41 })).to.include('from 1 to 40');
    expect(await refusal('list_notable_journal_entries', { ...YEAR, offset: -1 })).to.include('Invalid offset');
    expect(await refusal('get_hashtag_analysis', { ...hashtagArgs, limit: 101 })).to.include('from 1 to 100');
    expect(await refusal('get_hashtag_analysis', { ...hashtagArgs, limit: 21, includeExamples: true })).to.include('from 1 to 20');
    expect(await refusal('get_hashtag_analysis', { ...hashtagArgs, minOccurrences: 0 })).to.include('Invalid minOccurrences');
    expect(await refusal('get_hashtag_analysis', { ...hashtagArgs, includeExamples: 'yes' })).to.include('Invalid includeExamples');
  });

  it('AC-MEANING-04: get_medication_detailed_analysis says why a hashtag\'s change is missing, and gives no change as zero percent', async function () {
    const trend = (ratePerJournalEntry, prior, all) => ({ occurrenceCount: 4, ratePerJournalEntry, changePercentFromPriorCocktail: prior, changePercentFromAllCocktails: all });
    const combination = (cocktailId, startDate, incidents) => ({ cocktailId, startDate, endDate: startDate, medications: [], hashtagTrends: { behaviorConcepts: {}, incidents } });
    const data = { analysisData: { medicationEffectiveness: { cocktails: [
      combination('second', '2026-06-01', { Hitting: trend(0.4, 0, 0), Biting: trend(0.4, null, null), Kicking: trend(null, null, -1) }),
      combination('first', '2026-01-01', { Hitting: trend(0.4, null, 0) })
    ] } } };
    const incidents = async cocktailId => (await ask('get_medication_detailed_analysis', { cocktailId }, data)).answer.incidents
      .map(({ percentOfJournalDays, changeFromPrior, changeFromAll }) => [percentOfJournalDays, changeFromPrior, changeFromAll]);
    const noDays = 'N/A: no days with journal entries on this combination';
    expect(await incidents('second')).to.deep.equal([
      ['40%', '+0%', '+0%'],
      ['40%', 'N/A: on the combination before, it was seen too rarely to compare or no days had journal entries', 'N/A: no average across combinations to compare with'],
      [noDays, noDays, noDays]
    ]);
    expect(await incidents('first')).to.deep.equal([['40%', 'N/A: this is the first combination on record', '+0%']]);
  });

  it('AC-MEANING-03, AC-MORE-03: the tools\' descriptions say what limits an answer', function () {
    const definitions = new ToolRegistry(new SessionManager(), { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token' }).getToolDefinitions();
    const description = tool => definitions.find(({ name }) => name === tool).description;
    expect(description('get_medication_analysis')).to.include('every combination on record, whatever the time range');
    const inputs = tool => Object.keys(definitions.find(({ name }) => name === tool).inputSchema.properties);
    expect(inputs('list_journal_entries')).to.include.members(['timeRange', 'limit', 'offset']);
    expect(inputs('list_notable_journal_entries')).to.include.members(['limit', 'offset']);
    expect(inputs('get_hashtag_analysis')).to.include.members(['limit', 'offset', 'minOccurrences', 'includeExamples']);
    expect(description('search_journal_entries')).to.include('totalResults counts only the entries among the closest matches');
  });
});
