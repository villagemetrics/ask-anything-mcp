// The second reading of a finished report: a model lists where each number came from and what fails
// a criterion, and this program checks that list against the tools' own answers.
//
//   const review = await reviewReport({ models, prompt, criteria, modelImages, sample, conversation, page });
//   const faults = checkNumbers({ review, page, conversation, story });
//
// A model's faults are for the builder to confirm on the page. The program's are certain, apart
// from a number the model says was worked out, which the builder confirms.
const text = value => ({ type: 'text', text: value });
const picture = image => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: image.toString('base64') } });
const list = properties => ({ type: 'array', items: { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) } });
const string = { type: 'string' };
const strings = { type: 'array', items: string };
const whole = { type: 'integer' };
const ids = { type: 'array', items: whole };
const side = { type: 'object', additionalProperties: false, properties: { times: whole, outOf: whole }, required: ['times', 'outOf'] };

const SUBMIT_REVIEW = {
  name: 'submit_review',
  description: 'Hands in the review. Call it once.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['numbers', 'counts', 'comparisons', 'faults'],
    properties: {
      numbers: list({ ids, source: { type: 'string', enum: ['tool', 'parent', 'file', 'count', 'fixed', 'worked_out', 'none'] }, call: whole, quote: string, explain: string }),
      counts: list({ subject: string, known: string, startDate: string, endDate: string, times: whole, outOf: whole, definite: strings, possible: strings, subgroup: strings, ids }),
      comparisons: list({ subject: string, first: side, second: side, words: string }),
      faults: list({ criterion: string, what: string, where: string })
    }
  }
};

function journalAliases(calls) {
  const aliases = new Map();
  for (const { name, answer, isError } of calls) {
    if (name !== 'read_journal_entries' || isError) continue;
    for (const { journalEntryId } of JSON.parse(answer).entries) {
      if (!aliases.has(journalEntryId)) aliases.set(journalEntryId, `entry-${aliases.size + 1}`);
    }
  }
  return aliases;
}

const said = ({ turns, calls }, aliases) => turns.map(turn => {
  if (!turn.call) {
    const files = (turn.attachments || []).map(({ file, text }) => `ATTACHED FILE ${file}:\n${text}`);
    return [`${turn.from === 'parent' ? 'PARENT' : 'ASSISTANT'}: ${turn.text}`, ...files].join('\n\n');
  }
  const { number, name, input, answer, isError } = calls[turn.call - 1];
  if (name === 'create_web_page') return `CALL ${number} create_web_page: showed the page "${input.title}"`;
  let shown = name === 'get_report_guide' ? '(how to make the report; not shown here)' : answer;
  if (name === 'read_journal_entries' && !isError) {
    const page = JSON.parse(answer);
    for (const entry of page.entries) entry.journalEntryId = aliases.get(entry.journalEntryId);
    shown = JSON.stringify(page);
  }
  return `CALL ${number} ${name} ${JSON.stringify(input)}\nANSWER ${number}: ${shown}`;
}).join('\n\n');

export async function reviewReport({ models, prompt, criteria, modelImages, sample, conversation, page }) {
  const aliases = journalAliases(conversation.calls);
  const original = new Map([...aliases].map(([id, alias]) => [alias, id]));
  const content = [
    text(`THE CRITERIA\n\n${criteria}`),
    text('THE MODEL REPORT, about another child'), ...modelImages.map(({ image }) => picture(image)),
    ...(sample ? [text(`APP MOCKUP SAMPLE DEFINITION\n${sample}`)] : []),
    text(`THE CONVERSATION\n\n${said(conversation, aliases)}`),
    text('THE FINISHED REPORT, sheet by sheet'), ...page.images.map(picture),
    text(`THE FINISHED REPORT'S TEXT, with every number marked\n\n${page.markedText}`)
  ];
  const answer = await models.ask('reviewer', { system: prompt, tools: [SUBMIT_REVIEW], messages: [{ role: 'user', content }] });
  const handedIn = answer.content.find(({ type }) => type === 'tool_use');
  if (!handedIn) throw new Error('The reviewer did not hand in a review');
  for (const number of handedIn.input.numbers) {
    if (number.source !== 'tool' || conversation.calls[number.call - 1]?.name !== 'read_journal_entries') continue;
    number.quote = number.quote.replace(/("journalEntryId"\s*:\s*")(entry-\d+)(")/g,
      (match, prefix, alias, suffix) => original.has(alias) ? `${prefix}${original.get(alias)}${suffix}` : match);
  }
  for (const count of handedIn.input.counts) {
    for (const field of ['definite', 'possible', 'subgroup']) {
      count[field] = count[field].map(alias => original.get(alias) || alias);
    }
  }
  return handedIn.input;
}

const squeeze = value => value.replace(/\s+/g, ' ').trim();
const SMALL_NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const NUMBER_WORDS = new RegExp(`\\b(?:(${TENS.join('|')})(?:[- ](${SMALL_NUMBERS.slice(1, 10).join('|')}))?|(${SMALL_NUMBERS.join('|')}))\\b`, 'gi');
const asDigits = value => value.replace(NUMBER_WORDS, (_, tens, ones, small) => String(tens
  ? 10 * (TENS.indexOf(tens.toLowerCase()) + 2) + (ones ? SMALL_NUMBERS.indexOf(ones.toLowerCase()) : 0)
  : SMALL_NUMBERS.indexOf(small.toLowerCase())));
const valuesIn = value => (asDigits(value).match(/\d+(?:,\d{3})*(?:\.\d+)?/g) || []).map(number => Number(number.replace(/,/g, '')));
const MONTHS = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;

/** Every {name, first, second} of each check_comparisons call, with what the tool said of it. */
const checkedCounts = calls => calls.filter(({ name, isError }) => name === 'check_comparisons' && !isError)
  .flatMap(({ input, answer }) => (input.counts || []).map((sent, index) => ({ ...sent, said: JSON.parse(answer).counts[index] })));

/** Every {percent, word} a tool gave, wherever it sits in the answer. */
function comparisonsGiven(calls) {
  const given = [];
  const look = value => {
    if (!value || typeof value !== 'object') return;
    if (typeof value.word === 'string' && 'percent' in value) given.push(value);
    Object.values(value).forEach(look);
  };
  calls.filter(({ name, isError }) => !isError && ['check_comparisons', 'get_medicine_history'].includes(name)).forEach(({ answer }) => look(JSON.parse(answer)));
  return given;
}

// Read complete tool ranges only. An initial page or a later offset alone cannot prove a count.
function completeJournalRanges(calls) {
  const ranges = new Map();
  for (const { name, isError, input, answer } of calls) {
    if (name !== 'read_journal_entries' || isError) continue;
    const { startDate, endDate, entries, nextOffset, total } = JSON.parse(answer);
    const key = `${startDate}/${endDate}`;
    if (!ranges.has(key)) ranges.set(key, { startDate, endDate, pages: new Map() });
    ranges.get(key).pages.set(input.cursor ?? input.offset ?? 0, { entries, nextOffset, total });
  }
  return [...ranges.values()].flatMap(({ startDate, endDate, pages }) => {
    const expected = pages.get(0)?.total;
    const read = [...pages.values()];
    if (expected === undefined || !read.some(page => page.nextOffset === null)
      || read.some(page => page.total !== expected)) return [];
    const entries = new Map(read.flatMap(page => page.entries.map(entry => [entry.journalEntryId, entry])));
    return entries.size === expected ? [{ startDate, endDate, entries }] : [];
  }).sort((first, second) => first.startDate.localeCompare(second.startDate));
}

function entriesIn(ranges, startDate, endDate) {
  let nextDay = startDate;
  const entries = new Map();
  for (const range of ranges) {
    if (range.endDate < startDate || range.startDate > endDate) continue;
    if (range.startDate > nextDay) break;
    for (const [id, entry] of range.entries) {
      if (entry.date >= startDate && entry.date <= endDate) entries.set(id, entry);
    }
    if (range.endDate >= nextDay) {
      nextDay = new Date(Date.parse(range.endDate) + 86_400_000).toISOString().slice(0, 10);
    }
  }
  return nextDay > endDate ? entries : null;
}

export function checkNumbers({ review, page, conversation: { turns, calls }, story }) {
  const faults = [];
  const parentSaid = squeeze(turns.filter(({ from }) => from === 'parent').map(turn => turn.text).join('\n'));
  const fileContents = squeeze(turns.flatMap(({ attachments = [] }) => attachments.map(({ text }) => text)).join('\n'));
  const tokens = new Map(page.numbers.map(({ id, token }) => [id, token]));
  const allListed = review.numbers.flatMap(number => number.ids);
  const listed = new Set(allListed);
  if (listed.size !== allListed.length) faults.push('The review lists at least one printed number twice');
  const countedIds = new Set(review.counts.flatMap(count => count.ids || []));
  const missed = [...tokens.keys()].filter(id => !listed.has(id));
  if (missed.length) faults.push(`The review misses numbers ${missed.map(id => `${tokens.get(id)} (${id})`).join(', ')}`);

  for (const { ids, source, call, quote, explain } of review.numbers) {
    const shown = ids.map(id => `${tokens.get(id)} (${id})`).join(', ');
    if (source === 'count' && ids.some(id => !countedIds.has(id))) faults.push(`No count supplied for ${shown}`);
    if (source === 'none') faults.push(`No source for ${shown}: ${explain}`);
    if (source === 'worked_out') faults.push(`To confirm, worked out: ${shown}: ${explain}`);
    if (!['tool', 'parent', 'file'].includes(source)) continue;
    const from = { parent: parentSaid, file: fileContents, tool: calls[call - 1] && squeeze(calls[call - 1].answer) }[source];
    if (!quote || !from?.includes(squeeze(quote))) {
      faults.push(`${shown}: "${quote}" is not in ${source === 'tool' ? `call ${call}` : source}`);
      continue;
    }
    const values = valuesIn(quote);
    const absent = ids.filter(id => tokens.has(id) && !values.includes(valuesIn(tokens.get(id))[0]));
    if (absent.length && !(source !== 'tool' && MONTHS.test(quote))) faults.push(`${absent.map(id => `${tokens.get(id)} (${id})`).join(', ')} not in the quoted "${quote}"`);
  }

  const ranges = completeJournalRanges(calls);
  for (const { subject, known, startDate, endDate, times, outOf, definite, possible, subgroup } of review.counts) {
    if (![startDate, endDate].every(date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)))) {
      faults.push(`${subject}: the review gives no exact dates, so its count was not checked`);
      continue;
    }
    const eligible = entriesIn(ranges, startDate, endDate);
    if (!eligible) {
      faults.push(`${subject}, ${startDate} to ${endDate}: no complete journal reads cover the dates counted`);
      continue;
    }
    if (!story || !known) {
      const denominator = subgroup.length ? new Set(subgroup) : new Set(eligible.keys());
      const cited = new Set([...definite, ...possible]);
      if (cited.size !== definite.length + possible.length || [...denominator].some(id => !eligible.has(id))
        || [...cited].some(id => !denominator.has(id)) || (subgroup.length && denominator.size !== subgroup.length)) {
        faults.push(`${subject}: the review's count references duplicate entries or entries outside its dates or subgroup`);
      }
      if (times < definite.length || times > cited.size || outOf !== denominator.size || times > outOf) {
        faults.push(`${subject}, ${startDate} to ${endDate}: the page has ${times} of ${outOf}; the review found ${definite.length} clear and ${possible.length} possible matches in ${denominator.size} eligible entries`);
      }
      continue;
    }
    const right = story.count(known, { startDate, endDate });
    if (Math.abs(right.times - times) > 1 || right.outOf !== outOf) {
      faults.push(`${subject}, ${startDate} to ${endDate}: the page has ${times} of ${outOf}, the records ${right.times} of ${right.outOf}`);
    }
  }

  const checked = checkedCounts(calls);
  const same = (one, other) => one.times === other.times && one.outOf === other.outOf;
  for (const { subject, first, second, words } of review.comparisons) {
    const match = checked.find(sent => (same(sent.first, first) && same(sent.second, second)) || (same(sent.first, second) && same(sent.second, first)));
    const pair = `${subject}, ${first.times} of ${first.outOf} and ${second.times} of ${second.outOf}`;
    if (!match) { faults.push(`${pair}: never sent to check_comparisons`); continue; }
    const claims = /\b(more|less|fewer|better|worse|harder|easier|goes with|rose|fell|dropped)\b/i.test(words) && !/no clear|\bmay\b|not clear/i.test(words);
    if (claims && !match.said.clear) faults.push(`${pair}: "${words}" but the tool found nothing clear`);
    const direction = same(match.first, first) ? match.said.direction : { more: 'less', less: 'more', same: 'same' }[match.said.direction];
    if (claims && ((direction === 'less' && /\bmore (often|\w+)/i.test(words)) || (direction === 'more' && /\b(less|fewer)\b/i.test(words)))) faults.push(`${pair}: "${words}" is the wrong way round`);
  }

  const given = comparisonsGiven(calls);
  for (const [whole, sign, size, word] of page.text.matchAll(/([+\-−–]?)(\d+)%[^\S\t]*\n?[^\S\t]*(better|worse|similar|little to go on)/gi)) {
    const percent = Number(size) * (/[-−–]/.test(sign) ? -1 : 1);
    if (!given.some(one => one.word === word.toLowerCase() && Number.isFinite(one.percent)
      && (sign ? one.percent === percent : Math.abs(one.percent) === percent))) {
      faults.push(`"${squeeze(whole)}" is not a comparison any tool gave`);
    }
  }
  if (!/\b(he|she|his|her|him|hers)\b/i.test(parentSaid)) {
    const own = page.text.replace(/["“][^"”]*["”]/g, '');
    const pronoun = own.match(/.{0,40}\b(he|she|his|her|him|hers)\b.{0,30}/i);
    if (pronoun) faults.push(`To confirm, a pronoun that must not be the child's: "${squeeze(pronoun[0])}"`);
  }
  return faults;
}
