// The journal list over a stand-in for the feed API that pages as the real one does. That the real API
// gives each entry its date is proved by its own test/feed.test.js and by hosted/test/live/hostedToolsLiveApi.js.
import { expect } from 'chai';
import sinon from 'sinon';
import { SessionManager } from '../../src/session/sessionManager.js';
import { ListJournalEntriesTool } from '../../src/tools/journal/listJournalEntries.js';

const DAY = 86400;
const epochOf = time => Date.parse(time) / 1000;
const entry = (journalEntryId, entryDate, epoch = epochOf(`${entryDate}T17:00:00Z`)) => ({ type: 'journalentry', journalEntryId, entryDate, epoch, userName: 'Dana Cole', shortTitle: journalEntryId, summary: '' });

describe('list_journal_entries', function () {
  let clock;
  // 9:30 PM on December 20 in New York, and already December 21 in UTC
  beforeEach(() => { clock = sinon.useFakeTimers({ now: Date.parse('2026-12-21T02:30:00Z'), toFake: ['Date'] }); });
  afterEach(() => clock.restore());

  /**
   * A caller of the tool over a feed of these items, newest first as the API gives them. As there, an
   * item the reader may not see ('hidden') still takes its place in a page, which can so be empty.
   */
  function over(items, options = { readerTimeZone: 'America/New_York' }) {
    const feed = [...items].sort((a, b) => b.epoch - a.epoch);
    const sessions = new SessionManager();
    const sessionId = sessions.createSession('synthetic-user');
    sessions.setSelectedChild(sessionId, 'synthetic-child', 'Maya');
    const tool = new ListJournalEntriesTool(sessions, { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token', ...options });
    const asked = [];
    tool.apiClient.client.defaults.adapter = async config => {
      const { limit, offset } = config.params;
      asked.push(offset);
      return { status: 200, statusText: 'OK', headers: {}, config, data: { items: feed.slice(offset, offset + limit).filter(({ type }) => type !== 'hidden'), nextOffset: offset + limit < feed.length ? offset + limit : null } };
    };
    return { asked, list: args => tool.execute(args, { sessionId }) };
  }
  const ids = ({ results }) => results.map(({ journalEntryId }) => journalEntryId);

  it('AC-ENTRIES-02: gives each entry its own date, whatever moment the feed puts it at, and counts days from the reader\'s date', async function () {
    const items = [
      entry('evening', '2026-12-19', epochOf('2026-12-20T03:00:00Z')),
      entry('marked-two-days-back', '2026-12-18', epochOf('2026-12-16T20:00:00Z')),
      entry('ahead-of-utc', '2026-12-17', epochOf('2026-12-16T22:00:00Z'))
    ];
    const dates = async readerTimeZone => (await over(items, { readerTimeZone }).list({})).results.map(({ date, daysAgo }) => [date, daysAgo]);
    expect(await dates('America/New_York')).to.deep.equal([['2026-12-19', 1], ['2026-12-18', 2], ['2026-12-17', 3]]);
    expect(await dates(null)).to.deep.equal([['2026-12-19', null], ['2026-12-18', null], ['2026-12-17', null]]);
    // Ask Anything names no zone, and counts as its search does, from its server's date
    const zone = process.env.TZ;
    process.env.TZ = 'UTC';
    try {
      expect(await dates(undefined)).to.deep.equal([['2026-12-19', 2], ['2026-12-18', 3], ['2026-12-17', 4]]);
    } finally {
      if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    }
  });

  it('AC-MORE-01: holds that many calendar days ending today, and later dates, but nothing before', async function () {
    const items = [entry('tomorrow', '2026-12-21'), entry('today', '2026-12-20'), entry('first-day', '2026-12-14'), entry('day-before', '2026-12-13'),
      // Dated on the first day ahead of UTC and marked two days back: the feed puts it well before the range starts
      entry('first-day-early', '2026-12-14', epochOf('2026-12-11T10:30:00Z')),
      // Before it in the feed, an older card the list does not hold, then more than a whole page the reader may not see
      { type: 'behaviorscore', epoch: epochOf('2026-12-11T12:00:00Z') },
      ...Array.from({ length: 100 }, (_, index) => ({ type: 'hidden', epoch: epochOf('2026-12-11T11:00:00Z') + index }))];
    const week = await over(items).list({ timeRange: 'last_7_days' });
    expect(week.dateRange).to.deep.equal({ startDate: '2026-12-14', endDate: '2026-12-20' });
    expect(ids(week)).to.deep.equal(['tomorrow', 'today', 'first-day', 'first-day-early']);
    // With no zone, today is the UTC date
    const inUtc = await over(items, { readerTimeZone: null }).list({ timeRange: 'last_7_days' });
    expect(inUtc.dateRange).to.deep.equal({ startDate: '2026-12-15', endDate: '2026-12-21' });
    expect(ids(inUtc)).to.deep.equal(['tomorrow', 'today']);
    for (const [timeRange, startDate] of [['last_14_days', '2026-12-07'], ['last_30_days', '2026-11-21'], ['last_60_days', '2026-10-22']]) {
      expect((await over([]).list({ timeRange })).dateRange.startDate, timeRange).to.equal(startDate);
    }
  });

  it('AC-MORE-01: says how many the range holds and gives every one of them, a page at a time', async function () {
    // Four entries and a rating a day, for longer than the range, so the range spans several feed pages
    const now = epochOf('2026-12-20T17:00:00Z');
    const items = Array.from({ length: 90 }, (_, day) => {
      const date = new Date((now - day * DAY) * 1000).toISOString().slice(0, 10);
      return [...[0, 1, 2, 3].map(n => entry(`${date}-${n}`, date, now - day * DAY + n)), { type: 'behaviorscore', epoch: now - day * DAY }];
    }).flat();
    const { list, asked } = over(items);
    const seen = [];
    let page = { nextOffset: 0 };
    while (page.nextOffset !== undefined) {
      page = await list({ timeRange: 'last_30_days', limit: 40, offset: page.nextOffset });
      expect(page).to.include({ totalResults: 120, showing: page.results.length, hasMore: page.nextOffset !== undefined });
      expect(page.message).to.include(`120 journal entries are dated in this range, and this answer gives ${page.results.length} of them`);
      seen.push(...ids(page));
      expect(seen.length).to.be.at.most(120); // Or a tool that ignored offset would keep this going forever
    }
    expect(seen).to.have.length(120);
    expect(new Set(seen).size).to.equal(120);
    expect(seen).to.deep.equal([...seen].sort((a, b) => (a.slice(0, 10) < b.slice(0, 10) ? 1 : -1) * (a.slice(0, 10) === b.slice(0, 10) ? 0 : 1)));
    // Stops reading the feed once it is past the range
    expect(Math.max(...asked)).to.equal(150);
  });

  it('AC-MORE-01: lists an entry once when one added meanwhile moves it onto the next feed page', async function () {
    const items = Array.from({ length: 60 }, (_, index) => entry(`entry-${index}`, '2026-12-15', epochOf('2026-12-15T17:00:00Z') - index));
    const { list } = over([...items, { ...items[49], epoch: items[49].epoch - 0.5 }]);
    expect((await list({})).totalResults).to.equal(60);
  });

  it('fails, in place of guessing a date, when the API gives an entry without one, and refuses what it cannot page', async function () {
    const { entryDate, ...undated } = entry('undated', '2026-12-19');
    const failure = args => over([undated]).list(args).then(() => null, error => error.message);
    expect(await failure({})).to.include('without its date');
    expect(await failure({ timeRange: 'last_90_days' })).to.include('Invalid time range');
    for (const limit of [0, 41, 1.5, '10']) expect(await failure({ limit }), String(limit)).to.include('Invalid limit');
    for (const offset of [-1, 0.5]) expect(await failure({ offset }), String(offset)).to.include('Invalid offset');
  });
});
