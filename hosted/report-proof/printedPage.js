// A report as it prints: letter sheets in a headless browser, and the checks a program can make of them.
//
//   const browser = await openBrowser(api);            // Chromium at CHROMIUM_PATH
//   const page = await printPage(browser, html, folder);
//   page.faults      // ['Sheet 2: "Sleep" runs past the foot', …]
//   page.numbers     // [{ id, token, sheet }], every number in the text
//   page.markedText  // the text, each number followed by its id: 41⟦17⟧
//   page.images      // a PNG of each sheet
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LOGO = readFileSync(new URL('../../src/reports/text/villagemetrics-logo.svg', import.meta.url), 'utf8');
const LOGO_PATHS = [...LOGO.matchAll(/\sd="([^"]+)"/g)].map(([, d]) => d);

export function openBrowser(api) {
  const executablePath = process.env.CHROMIUM_PATH;
  if (!executablePath) throw new Error('Set CHROMIUM_PATH to a Chromium or Chrome');
  return api.apiRequire('playwright-core').chromium.launch({ executablePath });
}

/** Runs in the browser. Everything it needs comes in as an argument. */
function inspect(logoPaths) {
  const faults = [];
  const numbers = [];
  const marked = [];
  const sheets = [...document.querySelectorAll('.page')];
  if (!sheets.length) faults.push('No sheet has class "page"');
  if (document.querySelector('script')) faults.push('The page has a script');
  const short = text => `"${text.trim().replace(/\s+/g, ' ').slice(0, 60)}"`;

  const blockOf = element => {
    let block = element;
    while (block.parentElement && !(block instanceof SVGTextElement) && getComputedStyle(block).display === 'inline') block = block.parentElement;
    return block;
  };
  sheets.forEach((sheet, index) => {
    const name = `Sheet ${index + 1}`;
    const box = sheet.getBoundingClientRect();
    if (Math.abs(box.width - 816) > 1 || Math.abs(box.height - 1056) > 1) faults.push(`${name} is ${Math.round(box.width)} by ${Math.round(box.height)} pixels, not 816 by 1056`);

    const drawn = [...sheet.querySelectorAll('path')].map(path => path.getAttribute('d'));
    [...sheet.querySelectorAll('use')].forEach(use => {
      const source = document.querySelector(use.getAttribute('href') || use.getAttribute('xlink:href'));
      if (source) drawn.push(source.getAttribute('d'), ...[...source.querySelectorAll('path')].map(path => path.getAttribute('d')));
    });
    if (!logoPaths.every(path => drawn.includes(path))) faults.push(`${name} doesn't have the logo as given`);
    const logo = sheet.querySelector('.top svg');
    const logoScale = logo?.getScreenCTM();
    if (!logo || !logo.checkVisibility({ opacityProperty: true }) || !logoScale
      || logo.getBoundingClientRect().width < 100 || logo.getBBox().width * logoScale.a < logo.getBoundingClientRect().width * 0.8) {
      faults.push(`${name} has a logo that is shrunk inside its own frame`);
    }
    if (!sheet.querySelector('.line')) faults.push(`${name} has no colored line under the logo`);
    const foot = sheet.querySelector('.foot');
    if (!foot) faults.push(`${name} has no foot`);
    const footTop = foot ? foot.getBoundingClientRect().top : box.bottom;

    const lines = [];
    const walker = document.createTreeWalker(sheet, NodeFilter.SHOW_TEXT);
    let lastBlock;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!node.data.trim() || parent.closest('style,title,desc,defs')) continue;
      const style = getComputedStyle(parent);
      if (!parent.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && style.display !== 'contents') { faults.push(`${name}: ${short(node.data)} is hidden`); continue; }
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = parent instanceof SVGElement ? [parent.getBoundingClientRect()] : [...range.getClientRects()];
      for (const rect of rects.filter(({ width, height }) => width > 1 && height > 1)) {
        if (rect.left < box.left - 1 || rect.right > box.right + 1 || rect.top < box.top - 1 || rect.bottom > box.bottom + 1) faults.push(`${name}: ${short(node.data)} runs off the sheet`);
        else if (foot && !foot.contains(parent) && rect.bottom > footTop + 2) faults.push(`${name}: ${short(node.data)} runs past the foot`);
        lines.push({ node, text: node.data, left: rect.left + 1, right: rect.right - 1, top: rect.top + rect.height * 0.22, bottom: rect.bottom - rect.height * 0.22 });
      }
      for (let clip = parent; clip && clip !== sheet; clip = clip.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(clip);
        if (clip instanceof SVGElement && !(clip instanceof SVGSVGElement)) continue;
        if (overflowX === 'visible' && overflowY === 'visible') continue;
        const edge = clip.getBoundingClientRect();
        if (rects.some(rect => rect.right > edge.right + 2 || rect.left < edge.left - 2 || rect.bottom > edge.bottom + 3 || rect.top < edge.top - 3)) faults.push(`${name}: ${short(node.data)} is cut off`);
      }
      const scale = parent instanceof SVGElement ? parent.getScreenCTM().a : 1;
      if (parseFloat(style.fontSize) * scale < (scale === 1 ? 11.5 : 9.5)) faults.push(`${name}: ${short(node.data)} is too small to read`);

      const block = blockOf(parent);
      if (block !== lastBlock) marked.push(lastBlock ? '\n' : '');
      lastBlock = block;
      marked.push(node.data.replace(/\s+/g, ' ').replace(/\d+(?:[.,]\d+)*/g, token => {
        numbers.push({ id: numbers.length + 1, token, sheet: index + 1 });
        return `${token}⟦${numbers.length}⟧`;
      }));
    }
    marked.push(`\n--- end of sheet ${index + 1} ---\n`);
    lines.forEach((one, at) => lines.slice(at + 1).forEach(other => {
      if (one.node !== other.node && one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom) {
        faults.push(`${name}: ${short(one.text)} overlaps ${short(other.text)}`);
      }
    }));

    // Every score, a number from 1 to 4 with one decimal, has a word beside it or on its scale.
    const WORD = /very difficult|hard|good|excellent/i;
    const scores = document.createTreeWalker(sheet, NodeFilter.SHOW_TEXT);
    for (let node = scores.nextNode(); node; node = scores.nextNode()) {
      if (!/(^|[^\d.])[1-4]\.\d(?![\d.]|\s*(%|mg|ml|mcg))/.test(node.data) || node.parentElement.closest('style,title')) continue;
      const near = node.parentElement.closest('td,li,.scale,.card,.tile,p,svg') || node.parentElement.parentElement;
      const beside = near.textContent + (near.nextElementSibling?.textContent || '') + (near.previousElementSibling?.textContent || '');
      if (!WORD.test(beside)) faults.push(`${name}: the score in ${short(node.data)} has no word beside it`);
    }
    // A pointer sits where its score is: (score - 0.5) / 4 of the way along.
    sheet.querySelectorAll('.point, .mini i').forEach(pointer => {
      let near = pointer.textContent;
      if (!pointer.matches('.point')) {
        // A small scale follows its score, or comes just before it. One line can hold several.
        const mini = pointer.closest('.mini');
        const around = mini.closest('td,li,p') || mini.parentElement;
        const before = document.createRange();
        before.setStart(around, 0);
        before.setEndBefore(mini);
        near = before.toString().match(/[1-4]\.\d/g)?.at(-1) || around.textContent;
      }
      const score = Number(near.match(/[1-4]\.\d/)?.[0]);
      const left = parseFloat(pointer.style.left);
      if (score && Math.abs(left - ((score - 0.5) / 4) * 100) > 1) faults.push(`${name}: the pointer for ${score} is at ${left}%`);
    });
  });
  return { faults: [...new Set(faults)], numbers, markedText: marked.join(''), text: sheets.map(sheet => sheet.innerText).join('\n'), sheets: sheets.length };
}

export async function printPage(browser, html, folder, name) {
  const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
  const outside = [];
  await page.route('**/*', route => {
    outside.push(route.request().url());
    return route.abort();
  });
  try {
    await page.setContent(html, { waitUntil: 'load' });
    await page.emulateMedia({ media: 'print' });
    const found = await page.evaluate(inspect, LOGO_PATHS);
    if (outside.length) found.faults.push(`The page loads ${outside.join(', ')}`);
    const pdf = await page.pdf({ format: 'Letter', printBackground: true, preferCSSPageSize: true });
    writeFileSync(join(folder, `${name}.html`), html);
    writeFileSync(join(folder, `${name}.pdf`), pdf);
    const printed = (pdf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
    if (printed !== found.sheets) found.faults.push(`${found.sheets} sheets print on ${printed} pages`);
    const images = [];
    for (const [index, sheet] of (await page.locator('.page').all()).entries()) {
      images.push(await sheet.screenshot({ path: join(folder, `${name}-sheet${index + 1}.png`) }));
    }
    return { ...found, images };
  } finally {
    await page.close();
  }
}

/** Pictures of the named model reports, from the PRD's mockups. */
export async function picturesOfModels(browser, mockups, ids) {
  const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
  try {
    await page.goto(`file://${mockups}`);
    const images = [];
    for (const id of ids) {
      const count = await page.evaluate(heading => {
        let found = 0;
        for (let next = document.getElementById(heading).nextElementSibling; next && next.tagName !== 'H2'; next = next.nextElementSibling) {
          if (next.classList.contains('page')) next.dataset.model = `${heading}-${found++}`;
        }
        return found;
      }, id);
      for (let index = 0; index < count; index++) images.push({ id, image: await page.locator(`[data-model="${id}-${index}"]`).screenshot() });
    }
    return images;
  } finally {
    await page.close();
  }
}
