// The report proof: a Claude model makes real reports from the made-up child's records through the
// hosted tools, a second model plays the parent, and every number on the page is traced to its source.
//
//   export AWS_PROFILE=vmdev VM_API_CHECKOUT=../api PRODUCT_CHECKOUT=../product CHROMIUM_PATH=/usr/bin/chromium
//   node hosted/report-proof/run.js 2026-12-26                    every case, at once
//   node hosted/report-proof/run.js 2026-12-26 doctor too-little  only these
//   REPORT_ROUNDS=2 node hosted/report-proof/run.js 2026-12-26    every case twice, because no two reports are alike
//
// The date is the day `node dev-tools/made-up-report-child/manage.js write` last ran in the API's
// checkout: the records, and so the right counts, depend on it. Each run writes its conversation,
// pages, pictures and faults to hosted/report-proof/runs/<time>/<case>/. A case costs $1 to $3.
//
// It connects only as the made-up child's parent, once, and replaces that parent's earlier connection.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostedLive } from '../test/live/hostedLiveHarness.js';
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
const { doctor: questions } = JSON.parse(readFileSync(join(HERE, '../../src/reports/report-questions.json'), 'utf8'));
const cases = JSON.parse(readFileSync(join(HERE, 'cases/cases.json'), 'utf8'));
const chosen = asked.length ? asked : Object.keys(cases);
chosen.filter(name => !cases[name]).forEach(name => { throw new Error(`No case is called ${name}`); });

const rounds = Number(process.env.REPORT_ROUNDS || 1);

const read = path => readFileSync(join(HERE, path), 'utf8').trim();
const fill = (template, values) => template.replace(/\{\{(\w+)\}\}/g, (_, name) => {
  if (values[name] === undefined) throw new Error(`Nothing to put in place of {{${name}}}`);
  return values[name];
});
const today = new Date(`${recordsWritten}T12:00:00Z`);
const spoken = date => date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const daysAgo = days => spoken(new Date(today.getTime() - days * 86400000));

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

const runFolder = join(HERE, 'runs', new Date().toISOString().replace(/[:.]/g, '-'));
const live = await hostedLive();
const { api } = live;
const browser = await openBrowser(api);
let renewal;

async function runCase(caseName, round, tokens, story) {
  const { sheet, criteria, models: modelIds, neverOnPage = [] } = cases[caseName];
  const name = `${caseName}-${round}`;
  const folder = join(runFolder, name);
  mkdirSync(folder, { recursive: true });
  const save = (file, value) => writeFileSync(join(folder, file), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  const models = createModels();
  const claude = await live.claude(tokens, 'auto');
  try {
    const prompts = {
      assistant: fill(read('prompts/assistant.txt'), { today: spoken(today), instructions: claude.client.getInstructions() }),
      parent: fill(read('prompts/parent.txt'), {
        today: spoken(today), sheet: read(`cases/${sheet}`).replace(/\{\{date:(-?\d+)\}\}/g, (_, days) => daysAgo(Number(days)))
      })
    };
    const conversation = await holdConversation({ models, claude, prompts, onProgress: line => console.log(`${name}: ${line}`) });
    save('conversation.json', conversation);
    const { pages } = conversation;
    if (!pages.length) throw new Error('The assistant made no page');
    const printed = [];
    for (const [index, { html }] of pages.entries()) printed.push(await printPage(browser, html, folder, `version${index + 1}`));
    const page = printed.at(-1);
    const knownSubjects = [...new Set(story.entries.flatMap(({ subjects }) => subjects)), story.planted.never];
    const review = await reviewReport({
      models, conversation, page,
      prompt: fill(read('prompts/review.txt'), { knownSubjects: knownSubjects.join(', '), questions: questions.map(question => `"${question}"`).join(' ') }),
      criteria: criteriaText([...EVERY_CASE, ...criteria]),
      modelImages: await picturesOfModels(browser, join(product, PRD, 'mockups/model-reports.html'), modelIds)
    });
    save('review.json', review);
    save('page.json', { numbers: page.numbers, markedText: page.markedText });
    const result = {
      versions: pages.length, sheets: page.sheets, dollars: Number(models.spent().toFixed(2)),
      printing: printed.map(({ faults }, index) => ({ version: index + 1, faults })),
      numbers: checkNumbers({ review, page, conversation, story }),
      leftIn: pages.flatMap(({ html }, index) => neverOnPage.filter(word => html.toLowerCase().includes(word)).map(word => `version ${index + 1} says ${word}, which the parent wanted left out`)),
      toConfirm: review.faults
    };
    save('result.json', result);
    return result;
  } catch (error) {
    save('error.txt', error.stack);
    return { error: error.message, dollars: Number(models.spent().toFixed(2)) };
  } finally {
    await claude.close();
  }
}

let failed;
try {
  const { tellStory, PARENT } = api.apiRequire('./dev-tools/made-up-report-child/story');
  const story = tellStory(recordsWritten);
  let tokens = await live.connect(PARENT, undefined, { timeZone: 'America/New_York' });
  renewal = setInterval(async () => {
    const renewed = await live.connectSite.refresh(api.server, tokens.refresh_token);
    if (renewed.status === 200) tokens = renewed.body;
    else console.error(`The sign-in could not be renewed (${renewed.status}), so the tools will soon refuse every call.`);
  }, RENEW_EVERY_MS);
  const current = { get access_token() { return tokens.access_token; } };
  const results = await Promise.all(Array.from({ length: rounds }, (_, index) => index + 1)
    .flatMap(round => chosen.map(async name => [`${name}-${round}`, await runCase(name, round, current, story)])));
  // A case that broke has no report to judge. Faults found in a report are for the builder to confirm.
  failed = results.some(([, { error }]) => error);
  writeFileSync(join(runFolder, 'results.json'), JSON.stringify(Object.fromEntries(results), null, 2));
  console.log(JSON.stringify(Object.fromEntries(results), null, 2));
  console.log(`Saved in ${runFolder}`);
} finally {
  clearInterval(renewal);
  await browser.close();
  api.stop();
}
process.exit(failed ? 1 : 0);
