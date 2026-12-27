// The medicine history a report is made from, worked out over an API stood in for by its own answers.
// That the real API and a real published analysis give these shapes is proved by
// hosted/test/live/reportToolsLiveApi.js.
import { expect } from 'chai';
import { addDays, daysThrough, today, todayIn } from '../../src/reports/calendar.js';
import { readMedicineHistory } from '../../src/reports/medicineHistory.js';
import { describeChange, doseText, dosagesOf } from '../../src/reports/medicineRecords.js';

const NOW = today();
const ago = days => addDays(NOW, -days);
const mg = amount => ({ amount, unit: 'milligram' });
const morning = amount => ({ am: mg(amount), midday: null, pm: null });
const evening = amount => ({ am: null, midday: null, pm: mg(amount) });
const record = (name, dosages, startDate, endDate = null) => ({ medicationId: `${name}-${startDate}`, name, dosages, startDate, endDate });

/** A stretch as the analysis publishes it. */
const published = (medicines, startDate, endDate, more = {}) => ({
  startDate: `${startDate}T00:00:00Z`, endDate: `${endDate}T00:00:00Z`, isCurrent: endDate === NOW, durationDays: daysThrough(startDate, endDate),
  averageScore: 2.5, scoreChangePercentage: null, comparedToAveragePercentage: 0, journalEntryCount: 40, dataCoveragePercentage: 1,
  medications: medicines.map(([name, dosages]) => ({ name, dosages })), ...more
});
const analysisOf = (cocktails, generatedOn = NOW) => ({
  analysisMeta: { generatedOn: `${generatedOn}T09:00:00Z` },
  analysisData: { medicationEffectiveness: { overallAverageScore: 2.44, cocktails: [...cocktails].reverse() } }
});

/** An API that answers for one child. `scoreOn(day)` is the day's score, or null. */
function apiFor({ medications, analysis = null, analysisIsCurrent = true, firstScoredDay = null, scoreOn = () => null, entriesBetween = () => 7 }) {
  const asked = [];
  return {
    asked,
    getMedications: async (childId, options) => { expect(options).to.deep.equal({ analysisState: true }); return { medications, analysisIsCurrent }; },
    getAnalysisData: async () => analysis,
    listJournalEntries: async (childId, { startDate, endDate }) => ({ results: [], nextOffset: null, total: entriesBetween(startDate, endDate) }),
    getDayScores: async (childId, startDate, endDate) => {
      asked.push([startDate, endDate]);
      expect(daysThrough(startDate, endDate)).to.be.at.most(400);
      const days = Array.from({ length: daysThrough(startDate, endDate) }, (_, index) => addDays(startDate, index));
      return { firstScoredDay, days: days.filter(day => firstScoredDay && day >= firstScoredDay && scoreOn(day) !== null).map(date => ({ date, score: scoreOn(date), people: [] })) };
    }
  };
}
const read = options => readMedicineHistory(apiFor(options), 'child-1');
const spans = stretches => stretches.map(({ startDate, endDate, medicines }) => [startDate, endDate, medicines.map(({ name, dose }) => `${name} ${dose}`)]);

describe('Report medicine history', function () {
  describe('what the medicine records say', function () {
    it('AC-PAGE-03: words a dose as the app\'s medication card does', function () {
      const words = dosages => doseText(dosagesOf(dosages));
      expect(words(morning(1))).to.equal('1 mg in the morning');
      expect(words({ am: mg(50), midday: null, pm: mg(25) })).to.equal('75 mg a day: 50 mg in the morning, 25 mg in the evening');
      expect(words({ am: mg(0.1), midday: mg(0.2), pm: null })).to.equal('0.3 mg a day: 0.1 mg in the morning, 0.2 mg at midday');
      expect(words({ am: { amount: 2, unit: 'chewableTablet' }, midday: null, pm: { amount: 1, unit: 'tablet' } })).to.equal('2 chewable tablets in the morning, 1 tablet in the evening');
      expect(describeChange(dosagesOf(morning(1)), dosagesOf(morning(2)))).to.equal('down from 2 mg in the morning');
      expect(words({ am: { amount: 12, unit: 'dollop' }, midday: null, pm: null })).to.equal('12 dollop in the morning');
      expect(doseText([{ time: 'pm', amount: 2, unit: 'milligram' }, { time: 'pm', amount: 1, unit: 'milligram' }])).to.equal('1 mg in the evening, 2 mg in the evening');
    });

    it('AC-PAGE-13: lists what is taken now with when it and its dose began, planned medicines left out', async function () {
      const { takingNow, medicinesTaken } = await read({ medications: [
        record('Guanfacine', morning(1), ago(100), ago(41)), record('guanfacine ', morning(2), ago(40)),
        // Off it for one day, so this is a new time on it.
        record('Zinc', morning(5), ago(90), ago(32)), record('Zinc', morning(5), ago(30)),
        // Back-to-back records of one dose are one time on that dose, a shared changeover day included.
        record('Iron', morning(3), ago(80), ago(50)), record('Iron', morning(3), ago(50)),
        record('Fish oil', morning(1), null), record('Melatonin', evening(3), ago(60), ago(20)), record('Sertraline', morning(25), addDays(NOW, 3))
      ] });
      expect(takingNow).to.deep.equal([
        { name: 'guanfacine', dose: '2 mg in the morning', started: ago(100), doseSince: ago(40) },
        { name: 'Zinc', dose: '5 mg in the morning', started: ago(30), doseSince: ago(30) },
        { name: 'Iron', dose: '3 mg in the morning', started: ago(80), doseSince: ago(80) },
        { name: 'Fish oil', dose: '1 mg in the morning', started: null, doseSince: null }
      ]);
      expect(medicinesTaken).to.equal(5);
    });

    it('AC-PAGE-03: builds the stretches from the records while the comparisons are not ready, with no number filled in', async function () {
      const medications = [record('Methylphenidate', morning(5), ago(300), ago(251)), record('Methylphenidate', morning(10), ago(250), ago(201)),
        record('Melatonin', evening(1), ago(150)), record('Guanfacine', morning(1), ago(50), ago(21)), record('Guanfacine', evening(1), ago(20))];
      const answers = [
        await read({ medications, firstScoredDay: ago(320), scoreOn: () => 3 }),
        // Published before the counts were kept.
        await read({ medications, firstScoredDay: ago(320), scoreOn: () => 3, analysis: analysisOf([published([['Melatonin', evening(1)]], ago(150), NOW, { journalEntryCount: undefined })]) })
      ];
      for (const answer of answers) {
        expect(answer).to.deep.include({ comparisons: 'not_ready', through: NOW, changedSinceAnalysis: false, allMedicinesAverage: null, medicinesTaken: 3 });
        expect(spans(answer.stretches)).to.deep.equal([
          [ago(20), NOW, ['Melatonin 1 mg in the evening', 'Guanfacine 1 mg in the evening']],
          [ago(50), ago(21), ['Melatonin 1 mg in the evening', 'Guanfacine 1 mg in the morning']],
          [ago(150), ago(51), ['Melatonin 1 mg in the evening']],
          [ago(200), ago(151), []],
          [ago(250), ago(201), ['Methylphenidate 10 mg in the morning']],
          [ago(300), ago(251), ['Methylphenidate 5 mg in the morning']],
          [ago(320), ago(301), []]
        ]);
        expect(answer.stretches.map(({ medicines, stopped }) => [medicines.map(({ change }) => change), stopped])).to.deep.equal([
          [[null, 'changed from 1 mg in the morning'], []], [[null, 'new'], []], [['new'], []], [[], ['Methylphenidate']],
          [['up from 5 mg in the morning'], []], [['new'], []], [[], []]
        ]);
        expect(answer.stretches.map(({ current }) => current)).to.deep.equal([true, false, false, false, false, false, false]);
        for (const stretch of answer.stretches) {
          expect(stretch).to.include({ scoresSince: null, scoredDays: null, entries: null, average: null, meaning: null, onScale: null, comparedWithPrior: null, comparedWithAll: null });
        }
      }
    });

    it('AC-PAGE-03: gives the day scores began partway through a stretch, though the comparisons are not ready', async function () {
      const medications = [record('Zinc', morning(5), null, ago(101)), record('Zinc', morning(10), ago(100), ago(51)), record('Zinc', morning(5), ago(50))];
      const began = async firstScoredDay => (await read({ medications, firstScoredDay, scoreOn: () => 3 })).stretches.map(({ scoresSince }) => scoresSince);
      expect(await began(ago(70))).to.deep.equal([null, ago(70), null]);
      expect(await began(ago(100))).to.deep.equal([null, null, null]);
      expect(await began(ago(120))).to.deep.equal([null, null, ago(120)]);
    });

    it('tells a child with no medicine begun from one with no scores, and keeps an unknown first day unknown', async function () {
      const none = { comparisons: 'no_medicines', through: null, takingNow: [], changedSinceAnalysis: false, allMedicinesAverage: null, medicinesTaken: 0, stretches: [] };
      const old = analysisOf([published([['Zinc', morning(5)]], ago(30), NOW)]);
      expect(await read({ medications: [], analysis: old, firstScoredDay: ago(9), scoreOn: () => 3 })).to.deep.equal(none);
      expect(await read({ medications: [record('Zinc', morning(5), addDays(NOW, 1))] })).to.deep.equal(none);

      // Ended before it began, so it was never taken.
      expect(await read({ medications: [record('Zinc', morning(5), ago(5), ago(9))], firstScoredDay: ago(20), scoreOn: () => 3 }))
        .to.deep.include({ comparisons: 'not_ready', takingNow: [] }).and.have.property('stretches').with.length(1);

      const { comparisons, stretches, takingNow } = await read({ medications: [record('Zinc', morning(5), null, ago(11)), record('Zinc', morning(10), ago(10), ago(5))] });
      expect(comparisons).to.equal('no_scores');
      expect(takingNow).to.deep.equal([]);
      expect(stretches.map(({ startDate, days, medicines }) => [startDate, days, medicines.map(({ change }) => change)])).to.deep.equal([
        [ago(4), 5, []], [ago(10), 6, ['up from 5 mg in the morning']], [null, null, [null]]
      ]);
    });
  });

  describe('with a published analysis', function () {
    const twoStretches = (now = {}, before = {}) => [
      published([['Melatonin', evening(1)]], ago(160), ago(61), { averageScore: 2.35, comparedToAveragePercentage: -0.04, ...before }),
      published([['Melatonin', evening(1)], ['Guanfacine', morning(1)]], ago(60), NOW, { averageScore: 2.9, scoreChangePercentage: 0.23, comparedToAveragePercentage: 0.19, ...now })
    ];
    const medications = [record('Melatonin', evening(1), ago(160)), record('Guanfacine', morning(1), ago(60))];

    it('AC-PAGE-02, AC-PAGE-03: gives the published numbers with the word each allows', async function () {
      const answer = await read({ medications, analysis: analysisOf(twoStretches()), firstScoredDay: ago(160), scoreOn: () => 2.5 });
      expect(answer).to.deep.include({ comparisons: 'ready', through: NOW, changedSinceAnalysis: false, allMedicinesAverage: 2.4, medicinesTaken: 2 });
      expect(answer.stretches).to.deep.equal([
        { startDate: ago(60), endDate: NOW, current: true, days: 61, scoresSince: null, scoredDays: 61, entries: 40, numbersCover: null, average: 2.9, meaning: 'good day', onScale: '60%',
          medicines: [{ name: 'Melatonin', dose: '1 mg in the evening', change: null }, { name: 'Guanfacine', dose: '1 mg in the morning', change: 'new' }], stopped: [],
          comparedWithPrior: { percent: 23, word: 'better' }, comparedWithAll: { percent: 19, word: 'better' } },
        { startDate: ago(160), endDate: ago(61), current: false, days: 100, scoresSince: null, scoredDays: 100, entries: 40, numbersCover: null, average: 2.4, meaning: 'between hard and good', onScale: '47.5%',
          medicines: [{ name: 'Melatonin', dose: '1 mg in the evening', change: 'new' }], stopped: [],
          comparedWithPrior: { shows: 'dash' }, comparedWithAll: { percent: -4, word: 'similar' } }
      ]);
    });

    it('AC-PAGE-02: a child\'s only stretch on medicine shows two dashes', async function () {
      const { stretches: [only] } = await read({ medications: [medications[0]], analysis: analysisOf([published([['Melatonin', evening(1)]], ago(160), NOW)]), firstScoredDay: ago(160), scoreOn: () => 2.5 });
      expect([only.comparedWithPrior, only.comparedWithAll]).to.deep.equal([{ shows: 'dash' }, { shows: 'dash' }]);
    });

    it('AC-PAGE-02: counts days from the first score on, and looks at a stretch that is most of the all-medicines average', async function () {
      // Three years on melatonin, scored on 12 of the 40 days since the family joined.
      const long = { startDate: `${ago(1100)}T00:00:00Z`, durationDays: 1040, dataCoveragePercentage: 12 / 1040 };
      const options = { medications: [record('Melatonin', evening(1), ago(1100)), medications[1]], firstScoredDay: ago(100), scoreOn: () => 2.5 };
      const { stretches: [now, before] } = await read({ ...options, analysis: analysisOf(twoStretches({}, long)) });
      expect(before).to.include({ days: 1040, scoredDays: 12, scoresSince: ago(100) });
      const why = 'scores on 12 of the 40 days since scores began';
      expect(now.comparedWithPrior).to.deep.equal({ percent: 23, word: 'little to go on', why: `the medicines before, from ${ago(1100)}: ${why}` });
      expect(now.comparedWithAll).to.deep.equal({ percent: 19, word: 'little to go on', why: `the longest stretch, from ${ago(1100)}: ${why}` });
      expect(before.comparedWithAll).to.deep.equal({ percent: -4, word: 'little to go on', why });
      // Scores on 30 of the 40 days since they began are enough, whatever came before.
      const enough = await read({ ...options, analysis: analysisOf(twoStretches({}, { ...long, dataCoveragePercentage: 30 / 1040 })) });
      expect(enough.stretches[0]).to.deep.include({ comparedWithPrior: { percent: 23, word: 'better' }, comparedWithAll: { percent: 19, word: 'better' } });
    });

    it('AC-PAGE-02: the longest stretch counts against all medicines once it is more than half their days, and not at half', async function () {
      // Scored on 1 day in 10, so whether it counts decides the word. The other two hold 100 days between them.
      const longestOf = days => read({
        medications: [record('Zinc', morning(5), ago(99 + days), ago(100)), record('Zinc', morning(10), ago(99), ago(60)), record('Zinc', morning(15), ago(59))],
        analysis: analysisOf([published([['Zinc', morning(5)]], ago(99 + days), ago(100), { dataCoveragePercentage: 0.1 }),
          published([['Zinc', morning(10)]], ago(99), ago(60), { scoreChangePercentage: 0.1 }),
          published([['Zinc', morning(15)]], ago(59), NOW, { scoreChangePercentage: 0.23, comparedToAveragePercentage: 0.19 })]),
        firstScoredDay: ago(99 + days), scoreOn: () => 2.5
      });
      const [half, more] = await Promise.all([100, 110].map(longestOf));
      expect(half.stretches[0].comparedWithAll).to.deep.equal({ percent: 19, word: 'better' });
      expect(more.stretches[0].comparedWithAll).to.deep.equal({ percent: 19, word: 'little to go on', why: `the longest stretch, from ${ago(209)}: scores on 11 of 110 days` });
      // The stretch before is looked at on its own.
      expect(more.stretches[0].comparedWithPrior).to.deep.equal({ percent: 23, word: 'better' });
    });

    it('AC-PAGE-02: a stretch with no scores gives no average and no percent', async function () {
      const none = { averageScore: null, comparedToAveragePercentage: null, dataCoveragePercentage: 0 };
      const { stretches: [now, before] } = await read({
        medications, analysis: analysisOf(twoStretches({ scoreChangePercentage: null }, none)), firstScoredDay: ago(170), scoreOn: day => (day >= ago(60) ? 2.9 : null)
      });
      expect(before).to.deep.include({ average: null, meaning: null, onScale: null, comparedWithAll: { percent: null, word: 'little to go on', why: 'scores on 0 of 100 days' } });
      expect(now.comparedWithPrior).to.deep.equal({ percent: null, word: 'little to go on', why: `the medicines before, from ${ago(160)}: scores on 0 of 100 days` });
      expect(now.comparedWithAll.word).to.equal('better');
    });

    it('AC-PAGE-03: works out every time without medicine, however long, and marks a restart as new', async function () {
      const cocktails = [
        published([['Methylphenidate', morning(5)]], ago(900), ago(801), { dataCoveragePercentage: 0.1 }),
        published([['Methylphenidate', morning(5)]], ago(300), ago(201), { scoreChangePercentage: 0 })
      ];
      const api = apiFor({
        medications: [record('Methylphenidate', morning(5), ago(900), ago(801)), record('Methylphenidate', morning(5), ago(300), ago(201))],
        analysis: analysisOf(cocktails), firstScoredDay: ago(950),
        // 100 days at 4 and 400 at 2: an average of the reads' averages would not be 2.4.
        scoreOn: day => (day <= ago(701) ? 4 : 2), entriesBetween: (startDate, endDate) => daysThrough(startDate, endDate)
      });
      const { stretches } = await readMedicineHistory(api, 'child-1');
      expect(stretches.map(({ startDate, endDate, medicines, stopped }) => [startDate, endDate, medicines[0]?.change ?? null, stopped])).to.deep.equal([
        [ago(200), NOW, null, ['Methylphenidate']], [ago(300), ago(201), 'new', []], [ago(800), ago(301), null, ['Methylphenidate']],
        [ago(900), ago(801), 'new', []], [ago(950), ago(901), null, []]
      ]);
      expect(stretches[2]).to.deep.include({ days: 500, scoredDays: 500, entries: 500, average: 2.4, meaning: 'between hard and good', onScale: '47.5%', comparedWithPrior: { shows: 'dash' }, comparedWithAll: { shows: 'dash' } });
      expect(stretches[0].current).to.equal(true);
      // Before the time off was a thin stretch, no more than half of all the days on medicine.
      expect(stretches[1].comparedWithPrior).to.deep.equal({ percent: 0, word: 'little to go on', why: `the medicines before, from ${ago(900)}: scores on 10 of 100 days` });
      expect(stretches[1].comparedWithAll.word).to.equal('similar');
      expect(stretches[4]).to.include({ average: 4, scoresSince: null, days: 50 });
    });

    it('keeps an unknown first day unknown, whatever day the analysis starts it on', async function () {
      const undated = [record('Melatonin', evening(1), null), medications[1]];
      const { stretches: [now, before] } = await read({ medications: undated, analysis: analysisOf(twoStretches({}, { dataCoveragePercentage: 0.1 })), firstScoredDay: ago(160), scoreOn: () => 2.5 });
      expect(before).to.deep.include({ startDate: null, days: null, endDate: ago(61), average: 2.4, comparedWithAll: { percent: -4, word: 'little to go on', why: 'scores on 10 of 100 days' } });
      expect(before.medicines[0].change).to.equal(null);
      expect(now).to.include({ startDate: ago(60), days: 61 });
      expect(now.comparedWithPrior.why).to.equal('the medicines before: scores on 10 of 100 days');
    });

    it('ends today where the parent lives, though the analysis goes by a day that may already be tomorrow', async function () {
      const [zone, local] = ['Pacific/Kiritimati', 'Etc/GMT+12'].map(timeZone => [timeZone, todayIn(timeZone)]).find(([, day]) => day !== NOW);
      const api = apiFor({ medications: [...medications, record('Zinc', morning(5), addDays(local, 1))], analysis: analysisOf(twoStretches()), firstScoredDay: ago(160), scoreOn: () => 2.5 });
      const answer = await readMedicineHistory(api, 'child-1', zone);
      expect(answer.through).to.equal(local);
      expect(answer.stretches[0]).to.include({ endDate: local, days: daysThrough(ago(60), local) });
      expect(answer.takingNow.map(({ name }) => name)).to.deep.equal(['Melatonin', 'Guanfacine']);
    });

    it('runs the current stretch on to today for a family gone quiet, and the added days have no score', async function () {
      const asOf = ago(21);
      const quiet = (scoredDays, days) => ({ startDate: `${addDays(asOf, 1 - days)}T00:00:00Z`, endDate: `${asOf}T00:00:00Z`, isCurrent: true, durationDays: days, dataCoveragePercentage: scoredDays / days });
      const answer = scoredDays => read({ medications, analysis: analysisOf(twoStretches(quiet(scoredDays, 40)), asOf), firstScoredDay: ago(160), scoreOn: () => 2.5 });
      const enough = (await answer(31)).stretches[0];
      expect(enough).to.deep.include({ endDate: NOW, days: 61, scoredDays: 31, average: 2.9, entries: 40, comparedWithPrior: { percent: 23, word: 'better' } });
      const thin = (await answer(30)).stretches[0];
      expect(thin.comparedWithPrior).to.deep.equal({ percent: 23, word: 'little to go on', why: 'scores on 30 of 61 days' });
    });

    describe('once the records have changed since', function () {
      const asOf = ago(10);
      const none = { scoredDays: null, entries: null, average: null, meaning: null, onScale: null, numbersCover: null, comparedWithPrior: null, comparedWithAll: null };
      const melatonin = record('Melatonin', evening(1), ago(160));
      const guanfacine = (amount, startDate, endDate) => record('Guanfacine', morning(amount), startDate, endDate);
      /** Analysed on `asOf`: melatonin alone, then with guanfacine 1 mg from 60 days ago. */
      const changed = async (records, more = {}) => {
        const cocktails = twoStretches({ endDate: `${asOf}T00:00:00Z`, isCurrent: true, durationDays: 51 });
        const answer = await read({ medications: records, analysis: analysisOf(cocktails, asOf), analysisIsCurrent: false, firstScoredDay: ago(160), scoreOn: () => 2.5, ...more });
        expect(answer).to.include({ comparisons: 'ready', changedSinceAnalysis: true, through: NOW });
        // What the newest stretch lists is always what is taken today.
        expect(answer.stretches[0].medicines.map(({ name, dose }) => [name, dose])).to.deep.equal(answer.takingNow.map(({ name, dose }) => [name, dose]));
        return answer.stretches;
      };
      const dates = stretches => stretches.map(({ startDate, endDate }) => [startDate, endDate]);
      const better = { comparedWithPrior: { percent: 23, word: 'better' }, comparedWithAll: { percent: 19, word: 'better' } };

      it('AC-PAGE-03, AC-PAGE-11: gives every stretch since, with its days and what changed, and no number', async function () {
        // Two changes of this medicine, then another one started, each on its own day.
        const stretches = await changed([melatonin, guanfacine(1, ago(60), ago(9)), guanfacine(2, ago(8), ago(5)), guanfacine(3, ago(4)), record('Zinc', morning(5), ago(2))]);
        expect(dates(stretches)).to.deep.equal([[ago(2), NOW], [ago(4), ago(3)], [ago(8), ago(5)], [ago(60), ago(9)], [ago(160), ago(61)]]);
        expect(stretches.slice(0, 3).map(({ days, medicines }) => [days, medicines.map(({ change }) => change)])).to.deep.equal([
          [3, [null, null, 'new']], [2, [null, 'up from 2 mg in the morning']], [4, [null, 'up from 1 mg in the morning']]
        ]);
        for (const stretch of stretches.slice(0, 3)) expect(stretch).to.deep.include(none);
        expect(stretches.map(({ current }) => current)).to.deep.equal([true, false, false, false, false]);
        // The stretch it was in keeps its published numbers, and says they stop a day short of its end.
        expect(stretches[3]).to.deep.include({ days: 52, average: 2.9, entries: 40, scoredDays: 51, numbersCover: { startDate: ago(60), endDate: asOf }, ...better });
        expect(stretches[4]).to.deep.include({ average: 2.4, entries: 40, numbersCover: null, comparedWithAll: { percent: -4, word: 'similar' } });
      });

      it('AC-PAGE-11: keeps a time without medicine out of the stretch before it, and marks a restart on the same dose as new', async function () {
        const stretches = await changed([{ ...melatonin, endDate: ago(9) }, guanfacine(1, ago(60), ago(9)), { ...melatonin, startDate: ago(3) }, guanfacine(1, ago(3))]);
        expect(dates(stretches)).to.deep.equal([[ago(3), NOW], [ago(8), ago(4)], [ago(60), ago(9)], [ago(160), ago(61)]]);
        expect(stretches[0]).to.deep.include(none);
        expect(stretches[0].medicines.map(({ change }) => change)).to.deep.equal(['new', 'new']);
        expect(stretches[1]).to.deep.include({ medicines: [], stopped: ['Melatonin', 'Guanfacine'], average: 2.5, scoredDays: 5, entries: 7, numbersCover: null, comparedWithPrior: { shows: 'dash' } });
        expect(stretches[2]).to.deep.include({ average: 2.9, ...better });
      });

      it('AC-PAGE-11: shows the day a medicine stopped', async function () {
        const stretches = await changed([melatonin, guanfacine(1, ago(60), ago(6))]);
        expect(dates(stretches)).to.deep.equal([[ago(5), NOW], [ago(60), ago(6)], [ago(160), ago(61)]]);
        // Melatonin alone again, as in the oldest stretch, whose numbers stay where they were.
        expect(stretches[0]).to.deep.include({ stopped: ['Guanfacine'], ...none });
        expect(stretches[2]).to.include({ average: 2.4 });
      });

      it('AC-PAGE-11: dates a change recorded late by the day it happened, and says the published numbers run past it', async function () {
        const stretches = await changed([melatonin, guanfacine(1, ago(60), ago(16)), guanfacine(2, ago(15))]);
        expect(dates(stretches)).to.deep.equal([[ago(15), NOW], [ago(60), ago(16)], [ago(160), ago(61)]]);
        expect(stretches[0]).to.deep.include(none);
        expect(stretches[1]).to.deep.include({ days: 45, average: 2.9, numbersCover: { startDate: ago(60), endDate: asOf }, ...better });

        // Late enough to fall before the last stretch began: that one no longer follows the medicines it was compared with.
        const [now, between, before] = await changed([{ ...melatonin, endDate: ago(81) }, { ...melatonin, dosages: evening(2), startDate: ago(80), endDate: ago(61) }, { ...melatonin, startDate: ago(60) }, guanfacine(1, ago(60))]);
        expect([between.startDate, between.endDate]).to.deep.equal([ago(80), ago(61)]);
        expect(between).to.deep.include(none);
        expect(now).to.deep.include({ average: 2.9, comparedWithPrior: null, comparedWithAll: better.comparedWithAll });
        expect(before).to.deep.include({ endDate: ago(81), average: 2.4, numbersCover: { startDate: ago(160), endDate: ago(61) }, comparedWithPrior: { shows: 'dash' } });
      });

      it('keeps the numbers of a stretch whose first day was corrected, with the dates they are for', async function () {
        const [now, before] = await changed([melatonin, guanfacine(1, ago(50))]);
        expect(now).to.deep.include({ startDate: ago(50), days: 51, average: 2.9, numbersCover: { startDate: ago(60), endDate: asOf }, ...better });
        expect(before).to.deep.include({ endDate: ago(51), average: 2.4, numbersCover: { startDate: ago(160), endDate: ago(61) } });
        // A first day that was never on record stays unknown.
        const undated = await changed([record('Melatonin', evening(1), null), guanfacine(1, ago(60))]);
        expect(undated[1]).to.deep.include({ startDate: null, days: null, average: 2.4 });
        expect(undated[1].numbersCover).to.equal(null);
      });

      it('gives the numbers of a stretch now split by a break to the part that shares most of its days', async function () {
        const [now, off, tiny] = await changed([melatonin, guanfacine(1, ago(60), ago(58)), guanfacine(1, ago(50))]);
        expect(now).to.deep.include({ startDate: ago(50), average: 2.9, numbersCover: { startDate: ago(60), endDate: asOf }, comparedWithPrior: null });
        expect(off.stopped).to.deep.equal(['Guanfacine']);
        expect(tiny).to.deep.include({ startDate: ago(60), days: 3, ...none });
      });

      it('ends today where the parent lives, though the analysis ran on a day that is tomorrow there', async function () {
        const [zone, local] = ['Pacific/Kiritimati', 'Etc/GMT+12'].map(timeZone => [timeZone, todayIn(timeZone)]).find(([, day]) => day !== NOW);
        const tomorrow = addDays(local, 1);
        const cocktails = twoStretches({ endDate: `${tomorrow}T00:00:00Z`, isCurrent: true });
        const api = apiFor({ medications: [melatonin, guanfacine(1, ago(60)), record('Zinc', morning(5), local), record('Iron', morning(5), tomorrow)],
          analysis: analysisOf(cocktails, tomorrow), analysisIsCurrent: false, firstScoredDay: ago(160), scoreOn: () => 2.5 });
        const { through, stretches: [now, before] } = await readMedicineHistory(api, 'child-1', zone);
        expect([through, now.startDate, now.endDate, before.endDate]).to.deep.equal([local, local, local, addDays(local, -1)]);
        expect(now.medicines.map(({ name }) => name)).to.deep.equal(['Melatonin', 'Guanfacine', 'Zinc']);
        expect(before.numbersCover).to.deep.equal({ startDate: ago(60), endDate: local });
      });

      it('AC-PAGE-02: a first stretch that is no longer the only one waits for its comparison with all medicines', async function () {
        const only = analysisOf([published([['Melatonin', evening(1)]], ago(160), asOf, { isCurrent: true })], asOf);
        const [now, before] = await changed([melatonin, guanfacine(1, ago(4))], { analysis: only });
        expect(now).to.deep.include(none);
        expect(before).to.deep.include({ average: 2.5, comparedWithPrior: { shows: 'dash' }, comparedWithAll: null });
        // A correction that adds no stretch leaves it the only one.
        const [corrected] = await changed([{ ...melatonin, startDate: ago(150) }], { analysis: only });
        expect(corrected).to.deep.include({ startDate: ago(150), average: 2.5, comparedWithPrior: { shows: 'dash' }, comparedWithAll: { shows: 'dash' } });
      });
    });

    it('fails, and never answers with less, when the API\'s answer is not what it needs', async function () {
      const failing = change => {
        const api = apiFor({ medications: [record('Zinc', morning(5), ago(50), ago(30))], analysis: analysisOf([published([['Zinc', morning(5)]], ago(50), ago(30))]), firstScoredDay: ago(50), scoreOn: () => 3 });
        return readMedicineHistory(Object.assign(api, change), 'child-1').then(() => 'answered', error => error.message);
      };
      expect(await failing({ getMedications: async () => null })).to.equal('The medicine records could not be read. Try again.');
      // An API from before these reads.
      expect(await failing({ getMedications: async () => ({ medications: [] }) })).to.equal('The medicine records could not be read. Try again.');
      expect(await failing({ listJournalEntries: async () => ({ results: [], nextOffset: 1, total: undefined }) })).to.equal('The journal entries could not be counted. Try again.');
      expect(await failing({ getDayScores: async () => ({}) })).to.equal('The scores could not be read. Try again.');
    });
  });
});
