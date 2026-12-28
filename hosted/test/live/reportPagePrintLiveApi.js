// The page an assistant copies, printed: its medicine table and every example picture on letter paper,
// looked at in Chromium for text that is cut off, overlapping, too small or past the foot. It calls no
// API and no model. It proves the page the guide gives, not the one an assistant writes from it.
//
//   VM_API_CHECKOUT=../api CHROMIUM_PATH=/usr/bin/chromium npx mocha hosted/test/live/reportPagePrintLiveApi.js --timeout 60000 --exit
//
// Needs Chromium, pdftotext, and playwright-core from the API checkout's packages.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect } from 'chai';
import { loadReportTexts } from '../../../src/reports/reportTexts.js';
import { openBrowser, printPage } from '../../report-proof/printedPage.js';

const guide = loadReportTexts().guideFor('doctor');
/** The part of the guide that this finds. */
const taken = (pattern, from = guide) => {
  const found = from.match(pattern);
  if (!found) throw new Error(`The guide has nothing like ${pattern}`);
  return found[0];
};
const frame = taken(/<!doctype html>[\s\S]*?<\/body><\/html>/);
const section = taken(/<section class="page">[\s\S]*?<\/section>/, frame);
const tableHead = taken(/<table class="meds"><tr>[\s\S]*?<\/tr>/);
const pending = 'not in the comparisons yet';
const reason = '<span class="little">+7% little to go on: scores on 24 of 60 days; the medicines before: scores on 18 of the 50 days since scores began</span>';

const row = (number, prior, all) => `<tr><td><b>Stretch ${number}</b><br>60 days</td>
<td>Medicine A 2 mg in the evening, changed from 1 mg in the morning</td>
<td>In the first month, fewer worries before school.</td>
<td><b>2.5</b> between hard and good<br>24 entries</td><td>${prior}</td><td>${all}</td></tr>`;

const sheet = (content, { number = 1, total = 1, tight = false, title = 'Medicine history', lead = 'Newest stretch first.' } = {}) => section
  .replace('class="page"', tight ? 'class="page tight"' : 'class="page"')
  .replace('CHILD</b> · For READER', 'Sam Example</b> · For the doctor')
  .replace('TITLE', title).replace('LEAD', lead)
  .replace("...the parts, in the guide's order...", content)
  .replace('ASSISTANT from CHILD', 'the assistant from Sam')
  .replace('Page 1 of 1', `Page ${number} of ${total}`);
const tableOf = rows => `${tableHead}${rows.join('')}</table>`;

/** Every example picture in the guide, and what must be readable in each once it is printed. */
const PICTURES = [
  ['the score scale', /<div class="scale">[\s\S]*?Excellent day<\/div><\/div>/, ['Before 2.2', 'now 2.9', '1 Very difficult day', '2 Hard day', '3 Good day', '4 Excellent day']],
  ['the small scale', /<b>2\.9<\/b> good day<span class="mini">.*?<\/i><\/span>/, ['2.9 good day']],
  ['a comparison', /<b class="good">\+18%<\/b> better &nbsp;.*/, ['+18% better', '-14% worse', '-3% similar', '+7% little to go on: scores on 24 of 40 days']],
  ['a tile', /<div class="tile good-top">.*<\/div><\/div>/, ['Better', 'Less hitting', '9 to 3', 'of 41 entries, then of 44']],
  ['a row of "What changed"', /<table><tr><th>Mentions<\/th>[\s\S]*?<\/table>/, ['0% to 50% of entries', 'of 41 entries', 'since May 1', 'Hitting', '9 (22%)', '3 (7%)']],
  ['the medicine table', /<table class="meds">[\s\S]*?<\/table>/, ['vs. prior', 'vs. all', 'May 1, 2026', '44 days so far', 'up from 5 mg', 'Harder to fall asleep.', '40 entries', 'Nov 3, 2025', '179 days']],
  ['the weekly chart', /<div style="display:flex[^\n]*\n<svg[\s\S]*?<\/svg>/, ['Mar 1 to Apr 30: 2.2, hard day, 52 scored days', 'Since May 1: 2.9, good day, 41 scored days', '4 Excellent', '3 Good', '2 Hard', '1 Very difficult', 'March']],
  ['the medicine chart', /<svg width="704" height="160"[\s\S]*?<\/svg>/, ['Medicine A', '5 mg', '10 mg', 'Medicine B', '20 mg', 'Average', '2.2 hard day', '2.9 good day', '4 Excellent', '1 Very difficult', 'Nov 2025', 'today']]
];

describe('The page of a report, printed', function () {
  this.timeout(60000);
  let browser;
  let folder;
  before(async () => {
    const { VM_API_CHECKOUT: apiCheckout } = process.env;
    if (!apiCheckout) throw new Error('Set VM_API_CHECKOUT to the API checkout beside this one.');
    folder = mkdtempSync(join(tmpdir(), 'vm-report-print-'));
    browser = await openBrowser({ apiRequire: createRequire(resolve(apiCheckout, 'package.json')) });
  });
  after(async () => { await browser?.close(); });

  /** Prints the sheets, and gives what is wrong with them and the words on each piece of paper. */
  async function print(name, sheets) {
    const { faults } = await printPage(browser, frame.replace(section, sheets.join('\n')), folder, name);
    const file = join(folder, `${name}.pdf`);
    const papers = [...readFileSync(file).toString('latin1').matchAll(/\/MediaBox\s*\[([^\]]+)\]/g)].map(([, box]) => box.trim().split(/\s+/).map(Number));
    const words = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' }).split('\f').filter(text => text.trim());
    return { faults, papers, words, where: join(folder, `${name}.html`) };
  }
  /** One letter sheet for each, in points, and nothing wrong on any. */
  function expectClean({ faults, papers, words, where }, sheets) {
    expect(faults, where).to.deep.equal([]);
    expect(papers, where).to.deep.equal(Array(sheets).fill([0, 0, 612, 792]));
    expect(words, where).to.have.length(sheets);
  }

  const shortHistory = [row(1, pending, pending), row(2, reason, reason), row(3, pending, reason)];
  const longHistory = Array.from({ length: 12 }, (_, index) => row(index + 1, index % 3 ? reason : pending, reason));
  for (const [name, sheets, rows] of [
    ['tight', [sheet(tableOf(shortHistory), { tight: true })], 3],
    ['regular', [sheet(tableOf(shortHistory))], 3],
    ['continued', [0, 1, 2, 3].map(index => sheet(tableOf(longHistory.slice(index * 3, index * 3 + 3)), { number: index + 1, total: 4 })), 12]
  ]) {
    it(`AC-REPORT-13: prints every row of a ${name} medicine table, under its headings on each sheet`, async () => {
      const printed = await print(name, sheets);
      expectClean(printed, sheets.length);
      expect([...printed.words.join('\n').matchAll(/Stretch\s+(\d+)/g)].map(([, number]) => Number(number))).to.deep.equal(Array.from({ length: rows }, (_, index) => index + 1));
      for (const words of printed.words) expect(words).to.match(/vs\. prior/).and.match(/vs\. all/);
    });
  }

  for (const [name, pattern, said] of PICTURES) {
    it(`AC-REPORT-13: prints ${name} whole, on a regular sheet and a tight one`, async () => {
      const drawn = taken(pattern);
      const content = name === 'a tile' ? `<div class="tiles">${drawn.repeat(3)}</div>` : `<div>${drawn}</div>`;
      const printed = await print(name.replace(/\W+/g, '-'), [false, true].map((tight, index) => sheet(content, { tight, number: index + 1, total: 2, title: 'What the days were like', lead: 'One picture.' })));
      expectClean(printed, 2);
      for (const paper of printed.words) {
        // Word by word, since a label in a narrow cell prints on several lines.
        const words = new Set(paper.split(/\s+/));
        for (const label of said) for (const word of label.split(' ')) expect(words.has(word), `${label}: ${word}`).to.equal(true);
      }
    });
  }

  it('AC-REPORT-13: notices a history that runs past the foot, a label over another and one off the sheet', async () => {
    const { faults: past } = await print('too-long', [sheet(tableOf(longHistory))]);
    expect(past.join('\n')).to.match(/runs past the foot|runs off the sheet/);
    const label = (left, text) => `<text x="${left}" y="20" font-size="12">${text}</text>`;
    const { faults: crowded } = await print('crowded', [sheet(`<svg width="704" height="40" viewBox="0 0 704 40">${label(0, 'Before May')}${label(20, 'Since May')}${label(740, 'Medicine A')}</svg>`)]);
    expect(crowded.join('\n')).to.match(/"Before May" overlaps "Since May"/).and.match(/"Medicine A" runs off the sheet/);
  });
});
