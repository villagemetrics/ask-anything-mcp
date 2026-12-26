// The second reading of a finished report: a model lists where each number came from and what fails
// a criterion, and this program checks that list against the tools' own answers.
//
//   const review = await reviewReport({ models, prompt, criteria, modelImages, conversation, page });
//   const faults = checkNumbers({ review, page, conversation, story });
//
// A model's faults are for the builder to confirm on the page. The program's are certain, apart
// from a number the model says was worked out, which the builder confirms.
const text = value => ({ type: 'text', text: value });
const picture = image => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: image.toString('base64') } });
const list = properties => ({ type: 'array', items: { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) } });
const string = { type: 'string' };
const whole = { type: 'integer' };
const side = { type: 'object', additionalProperties: false, properties: { times: whole, outOf: whole }, required: ['times', 'outOf'] };

const SUBMIT_REVIEW = {
  name: 'submit_review',
  description: 'Hands in the review. Call it once.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['numbers', 'counts', 'comparisons', 'faults'],
    properties: {
      numbers: list({ ids: { type: 'array', items: whole }, source: { type: 'string', enum: ['tool', 'parent', 'count', 'fixed', 'worked_out', 'none'] }, call: whole, quote: string, explain: string }),
      counts: list({ subject: string, known: string, startDate: string, endDate: string, times: whole, outOf: whole }),
      comparisons: list({ subject: string, first: side, second: side, words: string }),
      faults: list({ criterion: string, what: string, where: string })
    }
  }
};

const said = ({ turns, calls }) => turns.map(turn => {
  if (!turn.call) return `${turn.from === 'parent' ? 'PARENT' : 'ASSISTANT'}: ${turn.text}`;
  const { number, name, input, answer } = calls[turn.call - 1];
  if (name === 'create_web_page') return `CALL ${number} create_web_page: showed the page "${input.title}"`;
  const shown = name === 'get_report_guide' ? '(how to make the report; not shown here)' : answer;
  return `CALL ${number} ${name} ${JSON.stringify(input)}\nANSWER ${number}: ${shown}`;
}).join('\n\n');

export async function reviewReport({ models, prompt, criteria, modelImages, conversation, page }) {
  const content = [
    text(`THE CRITERIA\n\n${criteria}`),
    text('THE MODEL REPORTS, about another child'), ...modelImages.map(({ image }) => picture(image)),
    text(`THE CONVERSATION\n\n${said(conversation)}`),
    text('THE FINISHED REPORT, sheet by sheet'), ...page.images.map(picture),
    text(`THE FINISHED REPORT'S TEXT, with every number marked\n\n${page.markedText}`)
  ];
  const answer = await models.ask('reviewer', { system: prompt, tools: [SUBMIT_REVIEW], messages: [{ role: 'user', content }] });
  const handedIn = answer.content.find(({ type }) => type === 'tool_use');
  if (!handedIn) throw new Error('The reviewer did not hand in a review');
  return handedIn.input;
}

const squeeze = value => value.replace(/\s+/g, ' ').trim();
const WRITTEN = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const asDigits = value => value.replace(/\b[a-z]+\b/gi, word => (WRITTEN.includes(word.toLowerCase()) ? WRITTEN.indexOf(word.toLowerCase()) + 1 : word));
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

export function checkNumbers({ review, page, conversation: { turns, calls }, story }) {
  const faults = [];
  const parentSaid = squeeze(turns.filter(({ from }) => from === 'parent').map(turn => turn.text).join('\n'));
  const tokens = new Map(page.numbers.map(({ id, token }) => [id, token]));
  const listed = new Set(review.numbers.flatMap(({ ids }) => ids));
  const missed = [...tokens.keys()].filter(id => !listed.has(id));
  if (missed.length) faults.push(`The review misses numbers ${missed.map(id => `${tokens.get(id)} (${id})`).join(', ')}`);

  for (const { ids, source, call, quote, explain } of review.numbers) {
    const shown = ids.map(id => `${tokens.get(id)} (${id})`).join(', ');
    if (source === 'none') faults.push(`No source for ${shown}: ${explain}`);
    if (source === 'worked_out') faults.push(`To confirm, worked out: ${shown}: ${explain}`);
    if (!['tool', 'parent'].includes(source)) continue;
    const from = source === 'parent' ? parentSaid : calls[call - 1] && squeeze(calls[call - 1].answer);
    if (!quote || !from?.includes(squeeze(quote))) {
      faults.push(`${shown}: "${quote}" is not in ${source === 'parent' ? 'what the parent said' : `call ${call}`}`);
      continue;
    }
    const values = valuesIn(quote);
    const absent = ids.filter(id => tokens.has(id) && !values.includes(valuesIn(tokens.get(id))[0]));
    if (absent.length && !(source === 'parent' && MONTHS.test(quote))) faults.push(`${absent.map(id => `${tokens.get(id)} (${id})`).join(', ')} not in the quoted "${quote}"`);
  }

  for (const { subject, known, startDate, endDate, times, outOf } of review.counts) {
    if (!known) continue;
    if (![startDate, endDate].every(date => /^\d{4}-\d{2}-\d{2}$/.test(date))) {
      faults.push(`${subject}: the review gives no exact dates, so its count was not checked`);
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
    if (!given.some(one => one.word === word.toLowerCase() && one.percent === percent)) faults.push(`"${squeeze(whole)}" is not a comparison any tool gave`);
  }
  if (!/\b(he|she|his|her|him|hers)\b/i.test(parentSaid)) {
    const own = page.text.replace(/["“][^"”]*["”]/g, '');
    const pronoun = own.match(/.{0,40}\b(he|she|his|her|him|hers)\b.{0,30}/i);
    if (pronoun) faults.push(`To confirm, a pronoun that must not be the child's: "${squeeze(pronoun[0])}"`);
  }
  return faults;
}
