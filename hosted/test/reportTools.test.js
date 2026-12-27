// The report guide and the four tools behind a report, asked for as Claude asks, through the whole
// hosted function: only the VillageMetrics API is stood in for. That the real API gives these answers
// is proved by hosted/test/live/reportToolsLiveApi.js, and the rules behind each word by test/reports.
//
//   AWS_PROFILE=vmdev npm run test:hosted
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect } from 'chai';
import { ToolRegistry } from '../../src/tools/registry.js';
import { SessionManager } from '../../src/session/sessionManager.js';
import { loadReportTexts } from '../../src/reports/reportTexts.js';
import { addDays, daysThrough, todayIn } from '../../src/reports/calendar.js';
import { DEVICE_INSTRUCTION } from './deviceInstruction.js';
import { startHostedStand } from './hostedStand.js';

const REPORTS = ['doctor', 'specialist', 'school', 'therapist', 'caregiver', 'sleep', 'behavior', 'medicine'];
const REPORT_TOOLS = ['get_report_guide', 'read_journal_entries', 'get_day_scores', 'get_medicine_history', 'check_comparisons'];
const FEED = 'GET /v1/feed/:childId';
const DAY_SCORES = 'GET /v1/children/:childId/day-scores';
const MEDICATIONS = 'GET /v1/children/:childId/medications';
const RECORD = 'POST /v1/assistant-connection/report-guides';
const ZONE = 'America/New_York';
const QUESTIONS_SHA256 = 'b6d070e82c78b0e98aab4ab5690af65984992497ffb2b7668a79dbc5a4481dab';
const NOW = todayIn(ZONE);
const reports = file => new URL(`../../src/reports/${file}`, import.meta.url);

const VILLAGE = { village: [
  { userId: 'user-ruth', name: 'Ruthie', fullName: 'Ruth Thompson', caregiverType: 'parentGuardian' },
  { userId: 'user-dana', name: 'Dana', fullName: 'Dana Cole', caregiverType: 'therapistAba' }
] };

/** The API's feed for a list of cards: a page of those filed on the dates asked for, and their total. */
const feedOf = cards => ({ query }) => {
  const filed = cards.filter(card => card.entryDate >= query.startDate && card.entryDate <= query.endDate);
  const [offset, limit] = [Number(query.offset), Number(query.limit)];
  return { items: filed.slice(offset, offset + limit), nextOffset: offset + limit < filed.length ? offset + limit : null, total: filed.length };
};
const card = (index, more = {}) => ({
  type: 'journalentry', journalEntryId: `entry-${index}`, entryDate: '2026-11-08', epoch: Date.parse('2026-11-09T01:30:00Z') / 1000, userId: 'user-ruth', userName: 'Ruth Thompson',
  caregiverType: 'Caregiver', text: `um supper was good ${index}`, cleanVersion: 'Supper was good.', caregiverHypotheses: ['The timer helps'], hashtags: [{ hashtag: '#Supper', commentary: 'Named' }], ...more
});
/** The API's scores: `scoreOf(date)` is a list of people's scores that day, or nothing. */
const scoresOf = (firstScoredDay, scoreOf) => ({ query: { startDate, endDate } }) => ({
  startDate, endDate, firstScoredDay,
  days: Array.from({ length: daysThrough(startDate, endDate) }, (_, index) => addDays(startDate, index)).flatMap(date => {
    const people = date >= firstScoredDay ? scoreOf(date) : undefined;
    return people ? [{ date, people, score: people.reduce((sum, { score }) => sum + score, 0) / people.length }] : [];
  })
});

describe('Hosted report tools', function () {
  this.timeout(60000);
  let stand;
  before(async () => { stand = await startHostedStand(); });
  after(async () => { await stand?.stop(); });

  async function parent({ select = true, timeZone = ZONE, ...answers } = {}) {
    const family = stand.family({ children: [{ childId: stand.childId(), fullName: 'Maya Thompson', preferredName: 'Maya' }], timeZone });
    Object.assign(family.answers, { 'GET /v1/children/:childId/village': VILLAGE }, answers);
    if (select) await stand.ask(family, 'select_child', { childName: 'Maya' });
    return family;
  }
  const askedFor = (family, path) => stand.sent(family).filter(request => request.path.endsWith(path));

  describe('report guides', function () {
    it('AC-GUIDE-01, AC-GUIDE-02, AC-REPORT-01: offers every report and gives its questions, page and real logo with no child selected', async function () {
      const family = await parent({ select: false });
      const claude = await stand.claude(family, 'auto');
      try {
        const questions = JSON.parse(readFileSync(reports('report-questions.json'), 'utf8'));
        const logo = readFileSync(reports('text/villagemetrics-logo.svg'), 'utf8');
        // Compared by eye with product/assets/logo-package/less-padding-logos/VM_logo_side_grey_text_transparent.png. Compare again before changing this.
        expect(createHash('sha256').update(logo).digest('hex')).to.equal('408958afbf3f87eb68815ea1b41c3b0cd7236852edd6fc0c0e70b9f42d8e8ddb');
        const tools = (await claude.tools()).filter(({ name }) => REPORT_TOOLS.includes(name));
        const definition = tools.find(({ name }) => name === 'get_report_guide');
        expect(definition.inputSchema.properties.report.enum).to.deep.equal(REPORTS);
        const instructions = claude.client.getInstructions();
        const guideTitles = {
          doctor: 'THIS REPORT: A VISIT WITH THE DOCTOR',
          specialist: 'FOR A NEW SPECIALIST',
          school: 'FOR A SCHOOL OR IEP TEAM',
          therapist: 'FOR A THERAPIST',
          caregiver: 'FOR A NEW CAREGIVER',
          sleep: 'ONE THING: SLEEP',
          behavior: 'ONE THING: A BEHAVIOR',
          medicine: 'ONE THING: A MEDICINE'
        };
        // What leads an assistant to the right guide, from the app's message or the parent's own words.
        expect(instructions).to.include('When a parent asks for a report, summary or page from the journal, call get_report_guide before any question or other tool.')
          .and.include('This holds whether they paste a message from the VillageMetrics app or ask in their own words.')
          .and.include('Choose doctor for a regular doctor visit, specialist for a new doctor, school for a teacher or IEP meeting, therapist for therapy or ABA, '
            + 'caregiver for a sitter or new caregiver, and sleep, behavior or medicine for a report about that one thing.');
        expect(definition.description).to.include('Call this first, before asking the parent anything, whenever they want a report, a summary or a page to bring to an appointment.');
        const described = {
          doctor: /^"doctor" is a report for a visit with the child's doctor/m,
          specialist: /^"specialist" gives a new specialist or clinician the full history/m,
          school: /^"school" is for a teacher, IEP meeting or school team/m,
          therapist: /^"therapist" is for an ABA therapist, BCBA or other therapist/m,
          caregiver: /^"caregiver" is a page for a new caregiver, babysitter/m,
          sleep: /^"sleep" shows hard and easy nights/m,
          behavior: /^"behavior" shows when a behavior happens, what came before it and what has helped/m,
          medicine: /^"medicine" covers one medicine or the history of all medicines/m
        };
        for (const report of REPORTS) {
          expect(definition.description).to.match(described[report]);
          const asked = questions[report].map((question, index) => `${index + 1}. ${question
            .replace('{{childName}}', "[the child's name]").replace('{{assistantName}}', '[your own name]')}`).join('\n');
          const guide = await claude.call('get_report_guide', { report });
          expect(guide).to.include(guideTitles[report]).and.include(asked).and.include(logo.trim());
          expect(guide.length).to.be.lessThan(45_000);
          expect(guide).to.not.match(/\{\{/);
          // AC-GUIDE-08 / AC-TOOLS-02: any connected assistant can use the guide without setup.
          expect(guide).to.not.match(/claude|anthropic|artifact/i).and.to.not.match(DEVICE_INSTRUCTION);
        }
        for (const words of [instructions, ...tools.map(tool => JSON.stringify(tool))]) {
          expect(words).to.not.match(/claude|anthropic|artifact/i).and.to.not.match(DEVICE_INSTRUCTION);
        }
        expect(await stand.ask(family, 'get_report_guide', { report: 'vacation' }))
          .to.equal(`Error: There is no guide for that report. Send one of: ${REPORTS.join(', ')}.`);
        expect(askedFor(family, '/report-guides').map(({ body }) => body.report)).to.deep.equal(REPORTS);
      } finally {
        await claude.close();
      }
    });

    it('AC-GUIDE-02: every report\'s questions are the app\'s, byte for byte', function () {
      // The app's copy, src/constants/report-questions.json in app-frontend, comes with the app's screens and is checked against the same hash.
      expect(createHash('sha256').update(readFileSync(reports('report-questions.json'))).digest('hex')).to.equal(QUESTIONS_SHA256);
      expect(Object.keys(JSON.parse(readFileSync(reports('report-questions.json'), 'utf8')))).to.deep.equal(REPORTS);
    });

    it('AC-GUIDE-07: every guide is the same text with a child selected, and says nothing about that child', async function () {
      const family = await parent();
      const childId = family.children[0].childId;
      for (const report of REPORTS) {
        const guide = await stand.ask(family, 'get_report_guide', { report });
        expect(guide, report).to.equal(loadReportTexts().guideFor(report));
        expect(guide, report).to.not.match(/maya|thompson/i).and.to.not.include(childId);
      }
    });

    it('AC-USE-01: tells the API which guide was asked for, and gives the guide whatever the API answers', async function () {
      const family = await parent({ select: false });
      // The stand-in has no answer for this route, so it is a 404 until one is given.
      const unrecorded = await stand.ask(family, 'get_report_guide', { report: 'doctor' });
      expect(stand.logged.at(-1)).to.include({ tool: 'get_report_guide', toolOutcome: 'ok', uncountedGuideError: 'AxiosError' });
      stand.answerAnyone[RECORD] = () => ({});
      const recorded = await stand.ask(family, 'get_report_guide', { report: 'doctor' });
      expect(stand.logged.at(-1)).to.not.have.property('uncountedGuideError');
      expect(recorded).to.equal(unrecorded).and.include('HOW TO MAKE A REPORT');
      expect(askedFor(family, '/report-guides').map(({ method, body }) => ({ method, body }))).to.deep.equal(Array(2).fill({ method: 'POST', body: { report: 'doctor' } }));

      stand.answerAnyone[RECORD] = () => new Promise(() => {});
      const started = Date.now();
      expect(await stand.ask(family, 'get_report_guide', { report: 'doctor' })).to.equal(recorded);
      expect(Date.now() - started).to.be.within(2_900, 5_000);
      delete stand.answerAnyone[RECORD];
    });
  });

  describe('read_journal_entries', function () {
    it('AC-REPORT-05, AC-REPORT-08: gives each entry in the family\'s own words, with who wrote it and when', async function () {
      const cards = [
        card(1),
        // Marked as being about the day before, and by someone no longer in the village.
        card(2, { epoch: Date.parse('2026-11-07T12:10:00Z') / 1000, userId: 'user-gone', userName: 'Kim Reyes', hashtags: undefined })
      ];
      const family = await parent({ [FEED]: feedOf(cards) });
      const answer = await stand.ask(family, 'read_journal_entries', { startDate: '2026-11-01', endDate: '2026-11-30' });
      expect(answer).to.deep.equal({
        childName: 'Maya Thompson', startDate: '2026-11-01', endDate: '2026-11-30', total: 2, shown: 2, nextPage: null, nextOffset: null,
        entries: [
          { journalEntryId: 'entry-1', date: '2026-11-08', weekday: 'Sunday', shownAt: '2026-11-08T20:30', author: 'Ruth Thompson', authorRole: 'parentGuardian', words: 'um supper was good 1', hashtags: ['#Supper'] },
          { journalEntryId: 'entry-2', date: '2026-11-08', weekday: 'Sunday', shownAt: '2026-11-07T07:10', author: 'Kim Reyes', authorRole: null, words: 'um supper was good 2', hashtags: [] }
        ]
      });
      expect(askedFor(family, family.children[0].childId)[0].query).to.deep.equal({ startDate: '2026-11-01', endDate: '2026-11-30', limit: '50', offset: '0' });

      const noZone = await parent({ [FEED]: feedOf(cards), timeZone: null });
      const { entries } = await stand.ask(noZone, 'read_journal_entries', { startDate: '2026-11-08', endDate: '2026-11-08' });
      expect(entries.map(({ shownAt }) => shownAt)).to.deep.equal([null, null]);
    });

    it('AC-REPORT-08: pages hold whole entries under the limit, and together hold every entry once', async function () {
      const cards = Array.from({ length: 130 }, (_, index) => card(index, { text: `${index}: ${'She laughed. "Again!"\n'.repeat(index % 90)}` }));
      const family = await parent({ [FEED]: feedOf(cards) });
      const claude = await stand.claude(family, 'auto');
      const read = [];
      let pages = 0;
      for (let request = { startDate: '2026-11-01', endDate: '2026-11-30' }; request !== null; pages++) {
        const answer = await claude.call('read_journal_entries', request);
        expect(answer.length).to.be.lessThan(45_000);
        const { entries, shown, total, nextPage } = JSON.parse(answer);
        expect([entries.length, total]).to.deep.equal([shown, 130]);
        read.push(...entries);
        expect(read.length).to.be.at.most(cards.length);
        if (nextPage) expect(nextPage).to.have.all.keys('cursor');
        if (pages === 0) {
          expect(await stand.ask(family, 'read_journal_entries', { ...nextPage, offset: 10 }))
            .to.equal('Error: To continue reading, send nextPage from the previous answer unchanged.');
        }
        request = nextPage;
      }
      await claude.close();
      expect(read.map(({ journalEntryId, words }) => [journalEntryId, words])).to.deep.equal(cards.map(({ journalEntryId, text }) => [journalEntryId, text]));
      expect(pages).to.be.within(4, 6);

      // Short entries: one answer holds more than one page of the feed.
      const short = await parent({ [FEED]: feedOf(Array.from({ length: 120 }, (_, index) => card(index))) });
      expect(await stand.ask(short, 'read_journal_entries', { startDate: '2026-11-01', endDate: '2026-11-30' })).to.include({ shown: 120, nextOffset: null });
    });

    it('gives an email longer than an answer a page alone, cut and marked', async function () {
      const family = await parent({ [FEED]: feedOf([card(1), card(2, { text: '"Quoted"\n'.repeat(9_000) }), card(3)]) });
      const claude = await stand.claude(family, 'auto');
      const pageAt = async offset => claude.call('read_journal_entries', { startDate: '2026-11-08', endDate: '2026-11-08', offset });
      expect(JSON.parse(await pageAt(0))).to.include({ shown: 1, nextOffset: 1 });
      const cut = await pageAt(1);
      expect(cut.length).to.be.within(40_000, 44_999);
      const { shown, nextOffset, entries: [entry] } = JSON.parse(cut);
      expect([shown, nextOffset]).to.deep.equal([1, 2]);
      expect(entry.words).to.match(/^"Quoted"\n.* \[Cut here\. The rest of this entry is too long to send\.\]$/s);
      await claude.close();
    });

    it('refuses dates it can\'t read, and an API that ignores them', async function () {
      const family = await parent({ [FEED]: { items: [card(1)], nextOffset: null } });
      const ask = args => stand.ask(family, 'read_journal_entries', args);
      expect(await ask({ startDate: '2026-02-30', endDate: '2026-03-01' })).to.equal('Error: startDate must be a date that exists, written YYYY-MM-DD, such as 2026-12-05.');
      expect(await ask({ startDate: '2026-03-02', endDate: '2026-03-01' })).to.equal('Error: startDate is after endDate. Send the earlier day as startDate.');
      expect(await ask({ startDate: '2025-01-01', endDate: '2026-02-05' })).to.equal('Error: Those dates cover more than 400 days. Ask for 400 days or fewer at a time.');
      expect(await ask({ cursor: 'not-a-page' })).to.equal('Error: To continue reading, send nextPage from the previous answer unchanged.');
      expect(askedFor(family, family.children[0].childId)).to.have.length(0);
      expect(await ask({ startDate: '2026-01-01', endDate: '2026-02-01' })).to.equal('Error: The journal entries for those dates could not be read. Try again.');
    });
  });

  it('AC-REPORT-02, AC-REPORT-11: get_day_scores gives every average with its words and the days behind it', async function () {
    const scoreOf = date => ({
      '2026-10-30': [{ userId: 'user-ruth', score: 2 }],
      '2026-11-01': [{ userId: 'user-ruth', score: 3 }, { userId: 'user-dana', score: 4 }],
      '2026-11-12': [{ userId: 'user-ruth', score: 2.25 }, { userId: 'user-gone', score: 1.25 }]
    })[date];
    const family = await parent({ [DAY_SCORES]: scoresOf('2026-10-30', scoreOf) });
    expect(await stand.ask(family, 'get_day_scores', { startDate: '2026-10-29', endDate: '2026-11-15' })).to.deep.equal({
      childName: 'Maya Thompson', startDate: '2026-10-29', endDate: '2026-11-15', average: 2.4, meaning: 'between hard and good', onScale: '47.5%', scoredDays: 3, days: 18,
      byPerson: [{ name: 'Ruth Thompson', role: 'parentGuardian', average: 2.4, meaning: 'between hard and good', onScale: '47.5%', scoredDays: 3 },
        { name: 'Dana Cole', role: 'therapistAba', average: 4, meaning: 'excellent day', onScale: '87.5%', scoredDays: 1 }],
      byMonth: [{ month: '2026-10', average: 2, meaning: 'hard day', onScale: '37.5%', scoredDays: 1 }, { month: '2026-11', average: 2.6, meaning: 'between hard and good', onScale: '52.5%', scoredDays: 2 }],
      byWeek: [{ startDate: '2026-10-29', average: 2.8, scoredDays: 2 }, { startDate: '2026-11-12', average: 1.8, scoredDays: 1 }],
      scores: [{ date: '2026-10-30', weekday: 'Friday', score: 2 }, { date: '2026-11-01', weekday: 'Sunday', score: 3.5 }, { date: '2026-11-12', weekday: 'Thursday', score: 1.8 }]
    });
    expect(await stand.ask(family, 'get_day_scores', { startDate: '2025-10-01', endDate: '2026-11-15' })).to.include('400 days or fewer');

    // The longest range, scored every day by everyone, is still one answer.
    const everyDay = await parent({ [DAY_SCORES]: scoresOf('2025-01-01', () => [{ userId: 'user-ruth', score: 2.75 }]) });
    const claude = await stand.claude(everyDay, 'auto');
    const answer = await claude.call('get_day_scores', { startDate: '2025-10-01', endDate: '2026-11-04' });
    await claude.close();
    expect(answer.length).to.be.lessThan(45_000);
    expect(JSON.parse(answer)).to.include({ days: 400, scoredDays: 400 });
  });

  it('AC-PAGE-03, AC-PAGE-13: get_medicine_history gives a long history in pages', async function () {
    const doses = Array.from({ length: 260 }, (_, index) => ({
      medicationId: `m-${index}`, name: 'Guanfacine', dosages: { am: { amount: 1 + index % 2, unit: 'milligram' }, midday: null, pm: null },
      startDate: addDays(NOW, -2 * (260 - index)), endDate: index === 259 ? null : addDays(NOW, -2 * (260 - index) + 1)
    }));
    const family = await parent({ [MEDICATIONS]: { medications: doses, analysisIsCurrent: false }, [DAY_SCORES]: scoresOf(null, () => undefined) });
    const claude = await stand.claude(family, 'auto');
    const stretches = [];
    for (let offset = 0; offset !== null;) {
      const answer = await claude.call('get_medicine_history', { offset });
      expect(answer.length).to.be.lessThan(45_000);
      const page = JSON.parse(answer);
      expect(page).to.deep.include({ childName: 'Maya Thompson', comparisons: 'no_scores', through: NOW, medicinesTaken: 1,
        takingNow: [{ name: 'Guanfacine', dose: '2 mg in the morning', started: doses[0].startDate, doseSince: doses[259].startDate }] });
      stretches.push(...page.stretches);
      offset = page.nextOffset;
    }
    await claude.close();
    expect(stretches.map(({ startDate }) => startDate)).to.deep.equal(doses.map(({ startDate }) => startDate).reverse());
    expect(askedFor(family, '/medications')[0].query).to.deep.equal({ analysisState: 'true' });
  });

  describe('check_comparisons', function () {
    // Hard days until 2026-01-31 and good ones since, with every Saturday very difficult.
    const scoreOf = date => [{ userId: 'user-ruth', score: new Date(date).getUTCDay() === 6 ? 1 : date <= '2026-01-31' ? 2 : 3 }];

    it('AC-REPORT-14: says which counts and averages may be called different', async function () {
      const family = await parent({ [DAY_SCORES]: scoresOf('2024-06-01', scoreOf) });
      const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
      const longStretch = { startDate: '2024-01-01', endDate: '2025-12-31' };
      const answer = await stand.ask(family, 'check_comparisons', {
        counts: [{ name: 'hitting', first: { times: 11, outOf: 58 }, second: { times: 4, outOf: 50 } }],
        averages: [
          { name: 'school days', first: { startDate: '2025-12-01', endDate: '2026-01-31', weekdays, except: ['2025-12-25'] }, second: { startDate: '2026-02-01', endDate: '2026-03-31', weekdays } },
          { name: 'since the visit', first: { startDate: '2025-12-01', endDate: '2025-12-31' }, second: { startDate: '2026-01-01', endDate: '2026-01-31' } },
          { name: 'a few days', first: { dates: ['2026-01-05', '2026-01-06', '2026-01-06'] }, second: { startDate: '2026-02-01', endDate: '2026-03-31' } },
          { name: 'two years', first: longStretch, second: { startDate: '2026-02-01', endDate: '2026-03-31' } },
          { name: 'average day now', first: longStretch, second: longStretch },
          // 1,096 days, scored on the 214 since the family's first score; and 162 days, scored on the last 10.
          { name: 'years before the first score', first: { startDate: '2022-01-01', endDate: '2024-12-31' }, second: { startDate: '2026-02-01', endDate: '2026-03-31' } },
          { name: 'just begun', first: { startDate: '2024-01-01', endDate: '2024-06-10' }, second: { startDate: '2026-02-01', endDate: '2026-03-31' } }
        ]
      });
      expect(answer.counts).to.deep.equal([{ name: 'hitting', firstPercent: 19, secondPercent: 8, clear: true, direction: 'less' }]);
      expect(answer.averages[0]).to.deep.equal({
        name: 'school days', first: { average: 2, meaning: 'hard day', onScale: '37.5%', scoredDays: 44, days: 44 }, second: { average: 3, meaning: 'good day', onScale: '62.5%', scoredDays: 42, days: 42 },
        comparison: { percent: 50, word: 'better' }
      });
      // 58 / 31 days, with four Saturdays, against 57 / 31, with five.
      expect(answer.averages[1].comparison).to.deep.equal({ percent: -2, word: 'similar' });
      expect(answer.averages[2]).to.deep.include({ first: { average: 2, meaning: 'hard day', onScale: '37.5%', scoredDays: 2, days: 2 } });
      expect(answer.averages[2].comparison).to.include({ word: 'little to go on', why: 'first: scores on 2 of 2 days' });
      // 731 days, of which the 579 since the family's first score count. Read 400 days at a time.
      expect(answer.averages[3].first).to.include({ days: 731, scoredDays: 579 });
      expect(answer.averages[3].comparison.word).to.equal('better');
      // The one-medicine guide asks for both sides of the same stretch and prints only the first.
      const { first, second } = answer.averages[4];
      expect(first).to.deep.equal({ average: 1.9, meaning: 'hard day', onScale: '35%', scoredDays: 579, days: 731 });
      expect(second).to.deep.equal(first);
      // Days before the first score don't count, toward half the days or toward 20 (RULE-007).
      expect(answer.averages[5].first).to.include({ days: 1096, scoredDays: 214 });
      expect(answer.averages[5].comparison.word).to.equal('better');
      expect(answer.averages[6].comparison).to.include({ word: 'little to go on', why: 'first: scores on 10 of the 10 days since scores began' });
      const reads = askedFor(family, '/day-scores').slice(1).map(({ query }) => query);
      expect(reads.every(({ startDate, endDate }) => daysThrough(startDate, endDate) <= 400 && startDate >= '2024-06-01')).to.equal(true);
      expect(reads.reduce((days, { startDate, endDate }) => days + daysThrough(startDate, endDate), 0)).to.equal(daysThrough('2024-06-01', '2026-03-31'));
    });

    it('refuses what it can\'t compare, saying what to send', async function () {
      const family = await parent({ [DAY_SCORES]: scoresOf('2024-06-01', scoreOf) });
      const ask = args => stand.ask(family, 'check_comparisons', args);
      const counts = first => ({ counts: [{ name: 'hitting', first, second: { times: 1, outOf: 5 } }] });
      const averages = first => ({ averages: [{ name: 'hard days', first, second: { startDate: '2026-02-01', endDate: '2026-03-31' } }] });
      expect(await ask({})).to.equal('Error: Send counts or averages, each a list of things to compare.');
      expect(await ask(counts({ times: 6, outOf: 5 }))).to.match(/^Error: In "hitting", times is larger than outOf\. Send /);
      expect(await ask(counts({ times: 1.5, outOf: 5 }))).to.match(/whole numbers, such as 11 and 58\.$/);
      expect(await ask(averages({ dates: ['2026-02-29'] }))).to.match(/^Error: In "hard days": Each of dates must be a date that exists/);
      expect(await ask(averages({ dates: [] }))).to.include('Send at least one date');
      expect(await ask(averages({ startDate: '2026-02-01', endDate: '2026-02-10', weekdays: ['Weekend'] }))).to.include('weekdays must be a list of Sunday');
      expect(await ask(averages({ startDate: '2026-02-01', endDate: '2026-02-01', except: ['2026-02-01'] }))).to.include('no day is left to compare');
      expect(await ask(averages(undefined))).to.include('startDate must be a date');
      expect(await ask(averages({ startDate: '2026-02-01', endDate: '2999-02-01' }))).to.include('2999-02-01 is still to come');
      expect(await ask(averages({ dates: ['2026-02-01', '2999-02-01'] }))).to.include('is still to come');
      expect(await ask(averages({ startDate: '0202-02-01', endDate: '2026-02-01' }))).to.include('more than 20 years');
    });
  });

  it('AC-GUIDE-07: every read is refused without a selected child, and a failed read is an error', async function () {
    const calls = [['read_journal_entries', { startDate: '2026-11-01', endDate: '2026-11-30' }], ['get_day_scores', { startDate: '2026-11-01', endDate: '2026-11-30' }],
      ['get_medicine_history', {}], ['check_comparisons', { averages: [{ name: 'x', first: { dates: ['2026-11-01'] }, second: { dates: ['2026-11-02'] } }] }]];
    const unselected = await parent({ select: false });
    for (const [tool, args] of calls) expect(await stand.ask(unselected, tool, args), tool).to.match(/^Error: No child selected/);
    const family = await parent();
    for (const status of [401, 403, 404, 500]) {
      family.refusal = { status, body: { error: 'Refused' } };
      for (const [tool, args] of calls) expect(await stand.ask(family, tool, args), `${tool} ${status}`).to.match(/^Error: /);
    }
  });

  it('AC-GUIDE-07: the package\'s own list of tools, which Ask Anything uses, has none of them', function () {
    const { tools } = new ToolRegistry(new SessionManager(), { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token' });
    expect([...tools.keys()].filter(name => REPORT_TOOLS.includes(name))).to.deep.equal([]);
    expect(tools.size).to.equal(18);
  });

  it('with the setting off, as in production before its release, offers no report tools and gives no instructions', async function () {
    const released = await startHostedStand({ reportToolsEnabled: false });
    try {
      const family = released.family({ children: [{ childId: released.childId(), fullName: 'Maya Thompson', preferredName: 'Maya' }] });
      for (const mode of ['legacy', 'auto']) {
        const claude = await released.claude(family, mode);
        const names = (await claude.tools()).map(({ name }) => name);
        expect(names).to.have.length(22);
        expect(names).to.not.include.members(['get_report_guide']);
        expect(names.filter(name => REPORT_TOOLS.includes(name))).to.deep.equal([]);
        expect(claude.client.getInstructions()).to.equal(undefined);
        await claude.close();
      }
      const claude = await stand.claude(await parent({ select: false }), 'legacy');
      expect((await claude.tools()).map(({ name }) => name).slice(-5)).to.deep.equal(REPORT_TOOLS);
      expect(claude.client.getInstructions()).to.include('get_report_guide');
      await claude.close();
    } finally {
      await released.stop();
    }
  });
});
