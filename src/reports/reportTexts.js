/**
 * Every word the report tools say, read once from the files in text/ and put together: nothing in
 * the code is wording. A guide is the rules for every report, then that report's own guide, then the
 * page to copy, logo included.
 *
 *   const texts = loadReportTexts();
 *   texts.reports                              // ['doctor', …], the reports there is a guide for
 *   texts.guideFor('doctor')                   // the whole answer of get_report_guide
 *   texts.descriptionFor('get_day_scores')     // that tool's description
 *   texts.instructions                         // what the server tells an assistant when it connects
 *
 * The questions come from report-questions.json, which the app keeps an identical copy of.
 */
import { readFileSync } from 'node:fs';
import { MAX_ANSWER_CHARACTERS } from './answerPage.js';

// Claude Code cuts a tool description, and a server's instructions, at these lengths.
const MAX_DESCRIPTION_CHARACTERS = 4096;
const MAX_INSTRUCTIONS_CHARACTERS = 2000;

const GUIDE_FILES = {
  doctor: 'guide-doctor.txt',
  specialist: 'guide-specialist.txt',
  school: 'guide-school.txt',
  therapist: 'guide-therapist.txt',
  caregiver: 'guide-caregiver.txt',
  sleep: 'guide-one-thing.txt',
  behavior: 'guide-one-thing.txt',
  medicine: 'guide-one-thing.txt'
};

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8').trim();

/** Fills each {{placeholder}}, and refuses a text left with one. */
function fill(text, values) {
  const filled = text.replace(/\{\{(\w+)\}\}/g, (placeholder, name) => values[name] ?? placeholder);
  const [left] = filled.match(/\{\{\w+\}\}/) || [];
  if (left) throw new Error(`A report text has nothing to put in place of ${left}`);
  return filled;
}

function readSections(text) {
  const parts = text.split(/^=== ([a-z_]+) ===\s*$/m);
  const sections = new Map();
  for (let index = 1; index < parts.length; index += 2) sections.set(parts[index], parts[index + 1].trim());
  return sections;
}

let loaded;

export function loadReportTexts() {
  if (loaded) return loaded;
  const said = readSections(read('./text/tool-descriptions.txt'));
  const section = (name, limit) => {
    const text = said.get(name);
    if (!text) throw new Error(`tool-descriptions.txt has no section for ${name}`);
    if (text.length >= limit) throw new Error(`${name} in tool-descriptions.txt must stay under ${limit} characters`);
    return text;
  };

  const questionsByReport = JSON.parse(read('./report-questions.json'));
  const rules = read('./text/rules-for-every-report.txt');
  const page = fill(read('./text/page-frame.txt'), { logo: read('./text/villagemetrics-logo.svg') });
  const oneThing = readSections(read('./text/guide-one-thing.txt'));
  const guides = new Map(Object.entries(GUIDE_FILES).map(([report, file]) => {
    const questions = questionsByReport[report].map((question, index) =>
      `${index + 1}. ${fill(question, { childName: '[the child\'s name]', assistantName: '[your own name]' })}`).join('\n');
    const topic = file === 'guide-one-thing.txt' ? oneThing.get(report) : read(`./text/${file}`);
    if (!topic) throw new Error(`There is no text for the ${report} report`);
    const guide = [rules, fill(topic, { questions }), page].join('\n\n');
    if (guide.length >= MAX_ANSWER_CHARACTERS) throw new Error(`The ${report} guide must stay under ${MAX_ANSWER_CHARACTERS} characters`);
    return [report, guide];
  }));

  loaded = Object.freeze({
    reports: Object.freeze([...guides.keys()]),
    guideFor: report => guides.get(report),
    descriptionFor: name => section(name, MAX_DESCRIPTION_CHARACTERS),
    instructions: section('instructions', MAX_INSTRUCTIONS_CHARACTERS)
  });
  return loaded;
}
