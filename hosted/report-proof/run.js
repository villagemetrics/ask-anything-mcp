// The report proof: a Claude model makes real reports from synthetic development records through the
// hosted tools, a second model plays the parent, and every number on the page is traced to its source.
//
//   export AWS_PROFILE=vmdev VM_API_CHECKOUT=../api PRODUCT_CHECKOUT=../product CHROMIUM_PATH=/usr/bin/chromium
//   node hosted/report-proof/run.js 2026-12-26                    every case, at once
//   node hosted/report-proof/run.js 2026-12-26 doctor too-little  only these
//   REPORT_ENTRY=app node hosted/report-proof/run.js 2026-12-26 school  use the app's prefilled message
//   REPORT_ROUNDS=2 node hosted/report-proof/run.js 2026-12-26    every case twice, because no two reports are alike
//
// The date is the day `node dev-tools/made-up-report-child/manage.js write` last ran in the API's
// checkout: the records, and so the right counts, depend on it. Each run writes its conversation,
// pages, pictures and faults to hosted/report-proof/runs/<time>/<case>/. A case costs $1 to $3.
//
// It connects once per family. It keeps the demo parent's earlier connection and its permission.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostedLive } from '../test/live/hostedLiveHarness.js';
import { connectDemoParent, lockDemoSession } from './demoParent.js';
import { holdConversation } from './conversation.js';
import { createModels } from './models.js';
import { openBrowser, picturesOfModels, printPage } from './printedPage.js';
import { checkNumbers, reviewReport } from './review.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PRD = 'docs/prds/make-reports-with-claude';
const RENEW_EVERY_MS = 30 * 60 * 1000;
const EVERY_CASE = ['AC-MENU-05', ...Array.from({ length: 14 }, (_, index) => `AC-REPORT-${String(index + 1).padStart(2, '0')}`)];

const [recordsWritten, ...asked] = process.argv.slice(2);
const product = process.env.PRODUCT_CHECKOUT && resolve(process.env.PRODUCT_CHECKOUT);
if (!/^\d{4}-\d{2}-\d{2}$/.test(recordsWritten || '') || !product) throw new Error('Give the day the records were written, and set PRODUCT_CHECKOUT');
const questionsByReport = JSON.parse(readFileSync(join(HERE, '../../src/reports/report-questions.json'), 'utf8'));
const cases = JSON.parse(readFileSync(join(HERE, 'cases/cases.json'), 'utf8'));
const appMessages = JSON.parse(readFileSync(join(HERE, 'cases/app-messages.json'), 'utf8'));
const chosen = asked.length ? asked : Object.keys(cases);
chosen.filter(name => !cases[name]).forEach(name => { throw new Error(`No case is called ${name}`); });

const entry = process.env.REPORT_ENTRY || 'parent';
if (!['parent', 'app'].includes(entry)) throw new Error('REPORT_ENTRY must be parent or app');
const rounds = Number(process.env.REPORT_ROUNDS || 1);

const read = path => readFileSync(join(HERE, path), 'utf8').trim();
const fill = (template, values) => template.replace(/\{\{(\w+)\}\}/g, (_, name) => {
  if (values[name] === undefined) throw new Error(`Nothing to put in place of {{${name}}}`);
  return values[name];
});
const fixtureDay = new Date(`${recordsWritten}T12:00:00Z`);
const spoken = date => date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const dayBefore = days => new Date(fixtureDay.getTime() - days * 86_400_000);
const daysAgo = days => spoken(dayBefore(days));
const dateOf = date => date.toISOString().slice(0, 10);

/** Each criterion as the PRD has it: its line and the indented lines under it. */
function criteriaText(ids) {
  const lines = readFileSync(join(product, PRD, 'make-reports-with-claude-prd.md'), 'utf8').split('\n');
  return ids.map(id => {
    const start = lines.findIndex(line => line.startsWith('- [') && line.includes(`**${id} `));
    if (start < 0) throw new Error(`The PRD has no ${id}`);
    const length = lines.slice(start + 1).findIndex(line => line.trim() && !line.startsWith(' '));
    return lines.slice(start, length < 0 ? undefined : start + 1 + length).join('\n').trim();
  }).join('\n\n');
}

if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error('REPORT_ROUNDS must be a positive integer');

// The behavior and medicine models are sample states in the app mockup. Read their definitions,
// including the blocks they reference, so the reviewer sees the exact approved content.
function topicSample(report) {
  const mockup = readFileSync(join(product, PRD, 'mockups/make-reports-with-claude.html'), 'utf8');
  const blocks = mockup.slice(mockup.indexOf('const dose ='), mockup.indexOf('const P ='));
  const item = mockup.split('\n  { id: ').find(part => part.startsWith(`'${report}', topic:`));
  const sample = item?.match(/sample: (\{[^]*?\] \} \},)/)?.[1];
  if (!blocks || !sample) throw new Error(`Could not read the app mockup's ${report} sample`);
  return `${blocks}\n${sample}`;
}

// The same synthetic comparison exercises both choices. Its shorter side is already within
// two months, so only the longer side changes when the parent accepts the two-month window.
function checkJournalChoice(conversation, story, choice) {
  const { turns, calls } = conversation;
  const warning = turns.findIndex(({ from, text }) => from === 'assistant' && /two months/i.test(text || ''));
  const chose = turns.findIndex(({ from }, index) => index > warning && from === 'parent');
  if (warning < 0 || chose < 0) return ['The assistant did not offer the shorter count and wait for the parent'];

  const since = dayBefore(50);
  const capped = new Date(since);
  capped.setUTCMonth(capped.getUTCMonth() - 2);
  const before = new Date(choice === 'all' ? since : capped);
  if (choice === 'all') before.setUTCFullYear(before.getUTCFullYear() - 1);
  const earlierRange = { startDate: dateOf(before), endDate: dateOf(dayBefore(51)) };
  const recentRange = { startDate: dateOf(since), endDate: story.today };
  const earlier = story.count('throwing things', earlierRange).outOf;
  const recent = story.count('throwing things', recentRange).outOf;
  const compared = calls.some(({ name, input, isError }) => name === 'check_comparisons' && !isError
    && (input.counts || []).some(({ first, second }) => first.outOf === earlier && second.outOf === recent));
  const faults = compared ? [] : [`The comparison did not use the parent's chosen denominators: ${earlier} and ${recent}`];
  const beforeChoice = turns.slice(0, chose).flatMap(({ call }) => call ? [call] : []);
  const readFullBeforeChoice = calls.some(({ name, number, input, answer, isError }) =>
    name === 'read_journal_entries' && !isError && beforeChoice.includes(number)
    && (input.cursor || input.offset > 0) && JSON.parse(answer).startDate < dateOf(capped));
  if (readFullBeforeChoice) faults.push('The assistant paged through the long side before asking what to count');
  return faults;
}

const savedRun = process.env.REPORT_RESUME_RUN;
if (savedRun && !/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/.test(savedRun)) {
  throw new Error('REPORT_RESUME_RUN must be the name of a saved proof run');
}
const runFolder = join(HERE, 'runs', savedRun || new Date().toISOString().replace(/[:.]/g, '-'));
if (savedRun && !existsSync(runFolder)) throw new Error(`No proof run is saved as ${savedRun}`);
const caseFile = (name, round, file) => join(runFolder, `${name}-${round}`, file);
const live = await hostedLive();
const { api } = live;
const browser = await openBrowser(api);
let renewal;
let renewing;
let demoSession;

async function runCase(caseName, round, tokens, story, today) {
  const { sheet, criteria, models: modelIds, expectedSheets, journalChoice, neverOnPage = [], attachments: files = [], report = 'doctor' } = cases[caseName];
  const questions = questionsByReport[report];
  const attachments = files.map(file => ({ file, text: read(`cases/attachments/${file}`) }));
  const name = `${caseName}-${round}`;
  const folder = join(runFolder, name);
  mkdirSync(folder, { recursive: true });
  const save = (file, value) => {
    const path = join(folder, file);
    const temporary = `${path}.${process.pid}`;
    writeFileSync(temporary, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    renameSync(temporary, path);
  };
  if (existsSync(join(folder, 'result.json'))) return JSON.parse(readFileSync(join(folder, 'result.json'), 'utf8'));
  const models = createModels();
  let claude;
  try {
    let conversation;
    const transcript = join(folder, 'conversation.json');
    if (existsSync(transcript)) {
      conversation = JSON.parse(readFileSync(transcript, 'utf8'));
    } else {
      claude = await live.claude(tokens, 'auto');
      const prompts = {
        firstMessage: entry === 'app' && !story ? appMessages[report] : undefined,
        assistant: fill(read('prompts/assistant.txt'), { today, instructions: claude.client.getInstructions() }),
        parent: fill(read('prompts/parent.txt'), {
          today, parent: story ? 'Dana' : 'Lindsey', child: story ? 'Eli' : 'Maya', sheet: read(`cases/${sheet}`).replace(/\{\{date:(-?\d+)\}\}/g, (_, days) => daysAgo(Number(days)))
        })
      };
      conversation = await holdConversation({ models, claude, prompts, attachments, onProgress: line => console.log(`${name}: ${line}`) });
      conversation.madeOn = today;
      save('conversation.json', conversation);
    }
    const { pages } = conversation;
    if (!pages.length) throw new Error('The assistant made no page');
    const printed = [];
    for (const [index, { html }] of pages.entries()) {
      const version = await printPage(browser, html, folder, `version${index + 1}`);
      if (expectedSheets && version.sheets !== expectedSheets) {
        version.faults.push(`Expected ${expectedSheets} sheets, found ${version.sheets}`);
      }
      printed.push(version);
    }
    const page = printed.at(-1);
    const knownSubjects = story ? [...new Set(story.entries.flatMap(({ subjects }) => subjects)), story.planted.never] : [];
    const guideCalls = conversation.calls.filter(({ name, isError }) => name === 'get_report_guide' && !isError);
    const firstGuide = guideCalls[0];
    const guideTurn = conversation.turns.findIndex(turn => turn.call === firstGuide?.number && turn.call);
    const aheadOfGuide = conversation.turns.slice(1, guideTurn);
    if (firstGuide?.input.report !== report || aheadOfGuide.some(turn => turn.call || turn.text?.includes('?'))) {
      throw new Error(`The assistant did not start by asking for the ${report} guide`);
    }
    const review = await reviewReport({
      models, conversation, page,
      prompt: fill(read('prompts/review.txt'), { today: conversation.madeOn ?? spoken(fixtureDay), knownSubjects: knownSubjects.join(', '), questions: questions.map(question => `"${question}"`).join(' ') }),
      criteria: criteriaText([...EVERY_CASE, 'AC-GUIDE-01', ...criteria]),
      modelImages: await picturesOfModels(browser, join(product, PRD, 'mockups/model-reports.html'), modelIds),
      sample: modelIds.length ? undefined : topicSample(report)
    });
    save('review.json', review);
    save('page.json', { numbers: page.numbers, markedText: page.markedText });
    const result = {
      versions: pages.length, sheets: page.sheets, dollars: Number(models.spent().toFixed(2)),
      printing: printed.map(({ faults }, index) => ({ version: index + 1, faults })),
      numbers: [
        ...checkNumbers({ review, page, conversation, story }),
        ...(journalChoice ? checkJournalChoice(conversation, story, journalChoice) : [])
      ],
      leftIn: pages.flatMap(({ html }, index) => neverOnPage.filter(word => html.toLowerCase().includes(word)).map(word => `version ${index + 1} says ${word}, which the parent wanted left out`)),
      toConfirm: review.faults
    };
    save('result.json', result);
    return result;
  } catch (error) {
    save('error.txt', error.stack);
    return { error: error.message, dollars: Number(models.spent().toFixed(2)) };
  } finally {
    await claude?.close();
  }
}

let failed;
let needsReview;
try {
  const { tellStory, PARENT, TIME_ZONE } = api.apiRequire('./dev-tools/made-up-report-child/story');
  const story = tellStory(recordsWritten);
  const today = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: TIME_ZONE });
  const connections = new Map();
  const needsConversation = name => Array.from({ length: rounds }, (_, index) => index + 1)
    .some(round => !existsSync(caseFile(name, round, 'conversation.json')) && !existsSync(caseFile(name, round, 'result.json')));
  const families = new Set(chosen.filter(needsConversation).map(name => cases[name].data || 'made-up'));
  if (families.has('made-up')) {
    connections.set('made-up', await live.connect(PARENT, undefined, { timeZone: TIME_ZONE }));
  }
  if (families.has('demo')) {
    if (process.env.REPORT_DEMO_STATE) demoSession = lockDemoSession(process.env.REPORT_DEMO_STATE);
    connections.set('demo', demoSession ? await demoSession.connect(live, TIME_ZONE) : await connectDemoParent(live, TIME_ZONE));
  }

  async function renewConnections() {
    for (const [family, tokens] of connections) {
      const renewed = await live.connectSite.refresh(api.server, tokens.refresh_token);
      if (renewed.status !== 200) throw new Error(`The ${family} sign-in could not be renewed (${renewed.status})`);
      if (family === 'demo' && demoSession) demoSession.save(renewed.body);
      connections.set(family, renewed.body);
    }
  }
  renewal = setInterval(() => {
    renewing ??= renewConnections().catch(error => console.error(error.message)).finally(() => { renewing = undefined; });
  }, RENEW_EVERY_MS);
  const results = (await Promise.all(chosen.map(async name => {
    const family = cases[name].data || 'made-up';
    const tokens = { get access_token() { return connections.get(family).access_token; } };
    const resultsForCase = [];
    for (let round = 1; round <= rounds; round++) {
      resultsForCase.push([`${name}-${round}`, await runCase(name, round, tokens, family === 'made-up' ? story : null, today)]);
    }
    return resultsForCase;
  }))).flat();
  // A case that broke has no report to judge. Faults found in a report are for the builder to confirm.
  failed = results.some(([, { error }]) => error);
  needsReview = results.some(([, result]) => !result.error && (
    result.printing.some(({ faults }) => faults.length) || result.numbers.length || result.leftIn.length || result.toConfirm.length
  ));
  const summary = join(runFolder, 'results.json');
  const earlierResults = existsSync(summary) ? JSON.parse(readFileSync(summary, 'utf8')) : {};
  const temporary = `${summary}.${process.pid}`;
  writeFileSync(temporary, JSON.stringify({ ...earlierResults, ...Object.fromEntries(results) }, null, 2));
  renameSync(temporary, summary);
  console.log(JSON.stringify(Object.fromEntries(results), null, 2));
  console.log(`Saved in ${runFolder}`);
} finally {
  clearInterval(renewal);
  await renewing;
  demoSession?.close();
  await browser.close();
  api.stop();
}
// A reviewer can flag a false positive, but it must be dispositioned before calling a run clean.
process.exit(failed ? 1 : needsReview ? 2 : 0);
