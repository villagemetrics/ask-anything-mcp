// What the two medication tools call current, and which days and doses they give, from results and
// histories the API returns (AC-REC-03 and AC-REC-04 of Medication Changes). The histories are the
// sample ones the app's tests use (app-frontend, src/testing/medicationSamples.ts). The answers of
// both tools to a usual result are in test/fixtures/toolAnswers.js.
import { expect } from 'chai';
import sinon from 'sinon';
import { SessionManager } from '../../src/session/sessionManager.js';
import { ToolRegistry } from '../../src/tools/registry.js';

const TODAY = '2026-12-21';
const mg = amount => ({ amount, unit: 'milligram' });
const TWO_UNITS = { am: { amount: 1, unit: 'tablet' }, midday: null, pm: { amount: 2, unit: 'milliliter' } };
const entry = (name, dosages, startDate, endDate = null) =>
  ({ medicationId: `${name}-${startDate}`, name, startDate, endDate, dosages: { am: null, midday: null, pm: null, ...dosages } });

describe('Medication tools', function () {
  const zone = process.env.TZ;
  let clock;
  beforeEach(() => {
    // West of UTC, where a stored day read as a time falls on the day before
    process.env.TZ = 'America/Los_Angeles';
    clock = sinon.useFakeTimers({ now: Date.parse(`${TODAY}T09:00:00Z`), toFake: ['Date'] });
  });
  afterEach(() => {
    clock.restore();
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  });

  async function ask(tool, args, { cocktails, medications }) {
    const sessions = new SessionManager();
    const sessionId = sessions.createSession('synthetic-user');
    sessions.setSelectedChild(sessionId, 'synthetic-child', 'Maya');
    const registry = new ToolRegistry(sessions, { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token', readerTimeZone: null });
    const instance = Object.values(registry.toolInstances).find(each => each.constructor.definition.name === tool);
    instance.apiClient.client.defaults.adapter = async config => {
      const data = config.url.includes('/analysis/')
        ? cocktails && { analysisMeta: { dateRange: { startDate: '2026-11-22T00:00:00Z', endDate: '2026-12-21T00:00:00Z' } }, analysisData: { medicationEffectiveness: { cocktails } } }
        : medications && { medications };
      if (!data) throw Object.assign(new Error('Not found'), { response: { status: 404 } });
      return { status: 200, statusText: 'OK', headers: {}, config, data: structuredClone(data) };
    };
    return JSON.parse(JSON.stringify(await registry.executeTool(tool, args, sessionId)));
  }
  const month = { timeRange: 'last_30_days' };
  const period = (startDate, endDate, medications, rest = {}) => ({
    cocktailId: `G-ABC-${startDate.replace(/-/g, '')}`, cocktailDisplayLabel: 'G-ABC', isCurrent: false,
    startDate: `${startDate}T00:00:00Z`, endDate: `${endDate}T00:00:00Z`, durationDays: 5, medications, averageScore: null,
    scoreChangePercentage: null, comparedToAveragePercentage: null, daysWithObservations: 0, dataCoveragePercentage: 0, totalBehaviorScoresAllCaregivers: 0, ...rest
  });
  const dose = (totalDosage, unit, dosages) => ({ name: 'Guanfacine', totalDosage, unit, dosages: { am: null, midday: null, pm: null, ...dosages } });

  describe('with an analysis', () => {
    const cocktails = [
      period('2026-12-19', '2026-12-20', [dose(null, null, TWO_UNITS)], { isCurrent: true, durationDays: 2 }),
      period('2026-12-05', '2026-12-18', [dose(1, 'milligram', { am: mg(1) })], { averageScore: 3, scoreChangePercentage: 0, comparedToAveragePercentage: -0.1 })
    ];

    it('call only the current period current, count it through today, and leave out scores it has no ratings for', async () => {
      const { medicationHistory, dateRange } = await ask('get_medication_analysis', month, { cocktails });
      expect(dateRange).to.deep.equal({ startDate: '11/22/2026', endDate: '12/21/2026' });
      expect(medicationHistory).to.deep.equal([
        { cocktailId: 'G-ABC-20261219', startDate: '12/19/2026', endDate: 'Currently taking', durationDays: 3,
          medications: [{ name: 'Guanfacine', dosages: { morning: { amount: 1, unit: 'tablet' }, midday: null, evening: { amount: 2, unit: 'milliliter' } } }],
          daysWithObservations: 0, dataCoveragePercentage: '0%' },
        { cocktailId: 'G-ABC-20261205', startDate: '12/5/2026', endDate: '12/18/2026', durationDays: 5, averageBehaviorScore: 3, comparedToPrevious: '+0%', comparedToAll: '-10%',
          medications: [{ name: 'Guanfacine', totalDosage: 1, unit: 'milligram' }], daysWithObservations: 0, dataCoveragePercentage: '0%' }
      ]);
      const details = await ask('get_medication_detailed_analysis', { cocktailId: 'G-ABC-20261219' }, { cocktails });
      expect(details).to.include({ startDate: '12/19/2026', endDate: 'Currently taking', durationDays: 3 });
      expect(details).to.not.have.any.keys('averageBehaviorScore', 'comparedToPrevious', 'comparedToAll');
      expect(details.medications[0].dosageBreakdown).to.deep.equal({
        morning: { amount: 1, unit: 'tablet' }, midday: null, evening: { amount: 2, unit: 'milliliter' }, totalDailyDosage: null
      });
    });

    it('call nothing current when no period is, or in a result from before periods said so', async () => {
      const before = cocktails.map(({ isCurrent, ...rest }) => rest);
      for (const result of [before, [{ ...cocktails[1] }]]) {
        expect(JSON.stringify(await ask('get_medication_analysis', month, { cocktails: result }))).to.not.include('Currently taking');
        expect((await ask('get_medication_detailed_analysis', { cocktailId: result[0].cocktailId }, { cocktails: result })).endDate).to.not.equal('Currently taking');
      }
    });

    it('give each of two times on the same doses its own details', async () => {
      const twice = [period('2026-12-05', '2026-12-18', [dose(1, 'milligram', { am: mg(1) })]), period('2026-03-01', '2026-03-31', [dose(1, 'milligram', { am: mg(1) })])];
      const starts = await Promise.all(twice.map(async ({ cocktailId }) =>
        (await ask('get_medication_detailed_analysis', { cocktailId }, { cocktails: twice })).startDate));
      expect(starts).to.deep.equal(['12/5/2026', '3/1/2026']);
    });
  });

  describe('before a first analysis', () => {
    const doses = async medications => (await ask('get_medication_analysis', month, { medications })).medicationHistory
      .map(({ name, status, startDate, endDate, durationDays }) => [name, status, startDate, endDate, durationDays]);

    it('give each dose by time of day, and label those planned and ended', async () => {
      const { medicationHistory, message, _medicationHistoryNote } = await ask('get_medication_analysis', month, { medications: [
        entry('Clonidine', { pm: mg(0.05) }, '2025-11-22', '2026-04-05'), entry('Clonidine', { pm: mg(0.1) }, '2026-04-06', '2026-12-31'),
        entry('Clonidine', { pm: mg(0.2) }, '2027-01-01'), entry('Fluoxetine', { am: mg(5), midday: mg(2.5) }, '2026-02-09', '2026-05-17')
      ] });
      expect(_medicationHistoryNote).to.include('The time range asked for does not limit it');
      expect(message).to.include('Found 1 current medications but no analysis data available');
      const byTime = dosages => ({ morning: null, midday: null, evening: null, ...dosages });
      expect(medicationHistory).to.deep.equal([
        { name: 'Clonidine', status: 'Planned, not started yet', startDate: '1/1/2027', endDate: null, durationDays: null, dosages: byTime({ evening: mg(0.2) }) },
        { name: 'Clonidine', status: 'Currently taking', startDate: '4/6/2026', endDate: '12/31/2026', durationDays: 260, dosages: byTime({ evening: mg(0.1) }) },
        { name: 'Fluoxetine', status: 'Ended', startDate: '2/9/2026', endDate: '5/17/2026', durationDays: 98, dosages: byTime({ morning: mg(5), midday: mg(2.5) }) },
        { name: 'Clonidine', status: 'Ended', startDate: '11/22/2025', endDate: '4/5/2026', durationDays: 135, dosages: byTime({ evening: mg(0.05) }) }
      ]);
    });

    it('count only the newer dose on the day one ends and the next starts, under the newest name', async () => {
      expect(await doses([entry('clonidine ', { pm: mg(0.05) }, '2026-12-01', TODAY), entry('Clonidine', { pm: mg(0.1) }, TODAY)])).to.deep.equal([
        ['Clonidine', 'Currently taking', '12/21/2026', null, 1], ['Clonidine', 'Ended', '12/1/2026', '12/20/2026', 20]
      ]);
    });

    it('call only the next dose current when one lasted only the day the next one started, but both when both did', async () => {
      const five = entry('Zinc', { pm: mg(5) }, '2026-11-03', '2026-11-03');
      expect(await doses([five, entry('Zinc', { pm: mg(7) }, '2026-11-03')])).to.deep.equal([
        ['Zinc', 'Currently taking', '11/3/2026', null, 49], ['Zinc', 'Ended', '11/3/2026', '11/3/2026', 0]
      ]);
      const onlyToday = amount => entry('Zinc', { pm: mg(amount) }, TODAY, TODAY);
      expect(await doses([onlyToday(5), entry('Zinc', { pm: mg(7) }, TODAY)])).to.deep.equal([
        ['Zinc', 'Currently taking', '12/21/2026', null, 1], ['Zinc', 'Ended', '12/21/2026', '12/21/2026', 0]
      ]);
      expect(await doses([onlyToday(5), onlyToday(7)])).to.deep.equal([
        ['Zinc', 'Currently taking', '12/21/2026', '12/21/2026', 1], ['Zinc', 'Currently taking', '12/21/2026', '12/21/2026', 1]
      ]);
    });

    it('call a dose current on its last day and one with no first day, but not one that ended yesterday', async () => {
      expect(await doses([entry('Zinc', { am: mg(1) }, '2026-12-01', TODAY), entry('Iron', { am: mg(1) }, '2026-12-02', '2026-12-20'), entry('Melatonin', { pm: mg(1) }, null)])).to.deep.equal([
        ['Iron', 'Ended', '12/2/2026', '12/20/2026', 19], ['Zinc', 'Currently taking', '12/1/2026', '12/21/2026', 21], ['Melatonin', 'Currently taking', null, null, null]
      ]);
    });

    it('call both current when two doses are recorded for the same time', async () => {
      expect(await doses([entry('Clonidine', { pm: mg(0.05) }, '2025-11-22'), entry('Clonidine', { pm: mg(0.1) }, '2026-04-06')])).to.deep.equal([
        ['Clonidine', 'Currently taking', '4/6/2026', null, 260], ['Clonidine', 'Currently taking', '11/22/2025', null, 395]
      ]);
    });

    it('say there is nothing when nothing is stored', async () => {
      for (const medications of [[], undefined]) {
        expect((await ask('get_medication_analysis', month, { medications })).message).to.include('No medication data or analysis available');
      }
    });
  });
});
