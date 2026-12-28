// The report tools against the real API, over the made-up child's development records: two years of
// scores and entries, five medicines, a time without any, and a published medicine analysis. The
// records are written by the API checkout's dev-tools/made-up-report-child/manage.js, whose
// story.js knows what is in them; run its `write` first where they are missing.
//
//   VM_API_CHECKOUT=../api AWS_PROFILE=vmdev npx mocha hosted/test/live/reportToolsLiveApi.js --timeout 180000 --exit
import { expect } from 'chai';
import { hostedLive } from './hostedLiveHarness.js';

const TOOL_LIMIT_MS = 50_000;
const dayOf = date => date.slice(0, 10);
const daysBefore = (date, days) => new Date(Date.parse(date) - days * 86400000).toISOString().slice(0, 10);
const percent = share => (share === null ? null : Math.round(share * 100) || 0);

describe('Report tools against the real API', function () {
  this.timeout(180000);

  let live;
  let claude;
  let story;
  let medications;      // the family's own medicine records, as the API gives them
  let published;        // the analysis's stretches, newest first, as the app's PDF report reads them
  const ask = async (name, args) => JSON.parse(await claude.call(name, args));

  before(async () => {
    live = await hostedLive();
    live.reset();
    const { tellStory, PARENT, CHILD } = live.api.apiRequire('./dev-tools/made-up-report-child/story');
    claude = await live.claude(await live.connect(PARENT, undefined, { timeZone: 'America/New_York' }), 'auto');
    await claude.call('select_child', { childName: CHILD.preferredName });
    // Signs an address in; the parent already has an account.
    const signedIn = await live.api.apiRequire('./test/helpers/authHelpers').createNonTermsAcceptedUser(live.api.server, PARENT.email);
    const { analysisMeta, analysisData } = live.ok(await live.as(signedIn, live.app().get(`/v1/children/${CHILD.childId}/analysis/last_365_days/users/village/medications`)));
    ({ medications } = live.ok(await live.as(signedIn, live.app().get(`/v1/children/${CHILD.childId}/medications`))));
    published = [...analysisData.medicationEffectiveness.cocktails].sort((a, b) => (a.startDate < b.startDate ? 1 : -1));
    story = tellStory(dayOf(analysisMeta.generatedOn));
  });
  after(() => claude?.close());
  afterEach(() => { live.intercept = undefined; });

  const medicinesOf = ({ medicines }) => medicines.map(({ name }) => name).sort();

  it('gives each stretch the published analysis\'s own numbers, and the time without medicine between them', async () => {
    const history = await ask('get_medicine_history');
    expect(history).to.include({ comparisons: 'ready', medicinesTaken: 5, nextOffset: null });
    const taken = history.stretches.filter(({ medicines }) => medicines.length);
    expect(taken).to.have.length(published.length);
    taken.forEach((stretch, index) => {
      const own = published[index];
      expect(stretch.startDate).to.equal(dayOf(own.startDate));
      expect(stretch.endDate).to.equal(own.isCurrent ? history.through : dayOf(own.endDate));
      expect(medicinesOf(stretch)).to.deep.equal([...new Set(own.medications.map(({ name }) => name))].sort());
      expect(stretch.entries).to.equal(own.journalEntryCount);
      expect(stretch.average).to.equal(Number(own.averageScore.toFixed(1)));
      for (const [given, share] of [[stretch.comparedWithPrior, own.scoreChangePercentage], [stretch.comparedWithAll, own.comparedToAveragePercentage]]) {
        if (given.shows === 'dash') expect(share).to.equal(null);
        else expect(given.percent).to.equal(percent(share));
      }
    });
    const [off, ...more] = history.stretches.filter(({ medicines }) => !medicines.length);
    expect(more).to.be.empty;
    const inside = story.entries.filter(({ date }) => date >= off.startDate && date <= off.endDate);
    expect(off).to.include({ entries: inside.length }).and.deep.include({ comparedWithPrior: { shows: 'dash' }, comparedWithAll: { shows: 'dash' } });
  });

  it('finds the same medicines and dates from the medicine records alone while there is no analysis', async () => {
    live.intercept = request => ((request.path || request.url).includes('/analysis/') ? { status: 404, body: { error: 'Not found' } } : null);
    const history = await ask('get_medicine_history');
    expect(history.comparisons).to.equal('not_ready');
    const taken = history.stretches.filter(({ medicines }) => medicines.length);
    expect(taken.map(({ startDate }) => startDate)).to.deep.equal(published.map(({ startDate }) => dayOf(startDate)));
    expect(taken.slice(1).map(({ endDate }) => endDate)).to.deep.equal(published.slice(1).map(({ endDate }) => dayOf(endDate)));
    taken.forEach((stretch, index) => {
      expect(medicinesOf(stretch)).to.deep.equal([...new Set(published[index].medications.map(({ name }) => name))].sort());
      expect(stretch).to.include({ average: null, comparedWithPrior: null });
    });
  });

  it('keeps the published numbers beside a medicine started since the analysis', async () => {
    const day = await ask('get_medicine_history');
    // Only the records' answer is stood in for: the child's own, and one more started today.
    const added = { ...medications[0], medicationId: 'started-today', name: 'Zinc', startDate: day.through, endDate: null };
    live.intercept = request => ((request.path || request.url).split('?')[0].endsWith('/medications') && !(request.path || request.url).includes('/analysis/')
      ? { status: 200, body: { medications: [...medications, added], analysisIsCurrent: false } } : null);
    const { stretches: [now, before, ...earlier], changedSinceAnalysis } = await ask('get_medicine_history');
    expect(changedSinceAnalysis).to.equal(true);
    expect(now).to.deep.include({ startDate: day.through, days: 1, entries: null, average: null, comparedWithPrior: null });
    expect(now.medicines.find(({ name }) => name === 'Zinc')).to.include({ change: 'new' });
    const { average, entries } = day.stretches[0];
    expect(before).to.deep.include({ endDate: daysBefore(day.through, 1), average, entries });
    // Every older stretch is as it was: the real records and the real analysis agree on each.
    const byName = ({ medicines, ...rest }) => ({ ...rest, medicines: [...medicines].sort((a, b) => a.name.localeCompare(b.name)) });
    expect(earlier.map(byName)).to.deep.equal(day.stretches.slice(1).map(byName));
  });

  it('reads every entry of a period once across its pages', async () => {
    const endDate = story.today;
    const startDate = daysBefore(endDate, 364);
    const written = story.entries.filter(({ date }) => date >= startDate && date <= endDate);
    const byId = (first, second) => first[0].localeCompare(second[0]);
    const read = [];
    let pages = 0;
    for (let request = { startDate, endDate }; request !== null;) {
      const page = await ask('read_journal_entries', request);
      expect(page).to.include({ total: written.length, startDate, endDate });
      read.push(...page.entries);
      expect(read.length).to.be.at.most(written.length);
      if (page.nextPage) expect(page.nextOffset).to.equal(read.length).and.to.be.lessThan(written.length);
      request = page.nextPage;
      pages++;
    }
    expect(pages).to.be.greaterThan(1);
    expect(read.map(({ journalEntryId, date, words }) => [journalEntryId, date, words]).sort(byId))
      .to.deep.equal(written.map(({ id, date, text }) => [id, date, text]).sort(byId));
  });

  it('reads 400 days of scores and entries well inside the tools\' time limit', async () => {
    const range = { startDate: daysBefore(story.today, 399), endDate: story.today };
    for (const name of ['get_day_scores', 'read_journal_entries']) {
      const started = Date.now();
      await ask(name, range);
      const took = Date.now() - started;
      console.log(`      ${name}, 400 days: ${(took / 1000).toFixed(1)} s`);
      expect(took, name).to.be.below(TOOL_LIMIT_MS / 2);
    }
  });
});
