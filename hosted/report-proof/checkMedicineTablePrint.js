// Prints fixed medicine-table cases from the served guide, with no API or model calls.
// Requires Chromium, pdftotext, and the adjacent API checkout's installed playwright-core.
//   VM_API_CHECKOUT=../api CHROMIUM_PATH=/usr/bin/chromium node hosted/report-proof/checkMedicineTablePrint.js
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadReportTexts } from '../../src/reports/reportTexts.js';
import { openBrowser, printPage } from './printedPage.js';

const guide = loadReportTexts().guideFor('doctor');
const frame = guide.match(/<!doctype html>[\s\S]*?<\/body><\/html>/)[0];
const section = frame.match(/<section class="page">[\s\S]*?<\/section>/)[0];
const tableHead = guide.match(/<table class="meds"><tr>[\s\S]*?<\/tr>/)[0];
const pending = 'not in the comparisons yet';
const reason = '<span class="little">+7% little to go on: scores on 24 of 60 days; the medicines before: scores on 18 of the 50 days since scores began</span>';

function row(number, prior, all) {
  return `<tr><td><b>Stretch ${number}</b><br>60 days</td>
<td>Medicine A 2 mg in the evening, changed from 1 mg in the morning</td>
<td>In the first month, fewer worries before school.</td>
<td><b>2.5</b> between hard and good<br>24 entries</td><td>${prior}</td><td>${all}</td></tr>`;
}

function sheet(rows, number, total, tight = false) {
  return section.replace('class="page"', tight ? 'class="page tight"' : 'class="page"')
    .replace('CHILD</b> · For READER', 'Sam Example</b> · For the doctor')
    .replace('TITLE', 'Medicine history')
    .replace('LEAD', number === 1 ? 'Newest stretch first.' : 'Medicine history continued.')
    .replace("...the parts, in the guide's order...", `${tableHead}${rows.join('')}</table>`)
    .replace('ASSISTANT from CHILD', 'the assistant from Sam')
    .replace('Page 1 of 1', `Page ${number} of ${total}`);
}

const shortHistory = [row(1, pending, pending), row(2, reason, reason), row(3, pending, reason)];
const longHistory = Array.from({ length: 12 }, (_, index) => row(index + 1, index % 3 ? reason : pending, reason));
const continuation = [0, 1, 2, 3].map(index => sheet(longHistory.slice(index * 3, index * 3 + 3), index + 1, 4));
const cases = [
  { name: 'tight', sheets: [sheet(shortHistory, 1, 1, true)], rows: shortHistory.length },
  { name: 'regular', sheets: [sheet(shortHistory, 1, 1)], rows: shortHistory.length },
  { name: 'continuation', sheets: continuation, rows: longHistory.length }
];

const { VM_API_CHECKOUT: apiCheckout } = process.env;
if (!apiCheckout) throw new Error('Set VM_API_CHECKOUT to the adjacent API checkout.');
const folder = mkdtempSync(join(tmpdir(), 'vm-medicine-table-print-'));
const browser = await openBrowser({ apiRequire: createRequire(resolve(apiCheckout, 'package.json')) });
try {
  for (const { name, sheets, rows } of cases) {
    const page = await printPage(browser, frame.replace(section, sheets.join('\n')), folder, name);
    assert.deepEqual(page.faults, [], `${name}: ${folder}`);
    assert.equal(page.sheets, sheets.length, name);
    const printed = execFileSync('pdftotext', [join(folder, `${name}.pdf`), '-'], { encoding: 'utf8' });
    const stretches = [...printed.matchAll(/Stretch\s+(\d+)/g)].map(([, number]) => Number(number));
    assert.deepEqual(stretches, Array.from({ length: rows }, (_, index) => index + 1), name);
    const printedSheets = printed.split('\f').filter(sheet => sheet.trim());
    assert.equal(printedSheets.length, sheets.length, name);
    for (const printedSheet of printedSheets) {
      assert.match(printedSheet, /vs\. prior/, name);
      assert.match(printedSheet, /vs\. all/, name);
    }
    console.log(`${name}: ${sheets.length} letter sheet(s), ${rows} rows in order, no print faults`);
  }
  console.log(`Print evidence: ${folder}`);
} finally {
  await browser.close();
}
