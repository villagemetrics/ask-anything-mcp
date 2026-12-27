import { expect } from 'chai';
import { checkNumbers, reviewReport } from '../../hosted/report-proof/review.js';

const START = '2026-11-01';
const END = '2026-11-30';
const entry = number => ({ journalEntryId: `fixture-${number}`, date: '2026-11-20' });
const page = { text: '', numbers: [{ id: 1, token: '2' }] };
const printedCount = { ids: [1], source: 'count' };
const demoCount = {
  ids: [1], subject: 'a hard night', known: '', startDate: START, endDate: END,
  times: 2, outOf: 3, definite: ['fixture-1'], possible: ['fixture-2'], subgroup: []
};

function readPage(input, nextOffset, entries) {
  return {
    name: 'read_journal_entries', input: typeof input === 'number' ? { offset: input } : input,
    answer: JSON.stringify({ startDate: START, endDate: END, nextOffset, total: 3, entries })
  };
}
const first = readPage(0, 2, [entry(1), entry(2)]);
const last = readPage(2, null, [entry(3)]);

function faults(calls, counts) {
  return checkNumbers({ review: { numbers: [printedCount], counts, comparisons: [] }, page, conversation: { turns: [], calls } });
}

describe('Report proof counts', function () {
  it('requires provenance for every printed count and the last page of the dates it counts', function () {
    expect(faults([], [])).to.deep.equal(['No count supplied for 2 (1)']);
    expect(faults([first], [demoCount])).to.deep.equal([
      'a hard night, 2026-11-01 to 2026-11-30: no complete journal reads cover the dates counted'
    ]);
    expect(faults([last, first], [demoCount])).to.deep.equal([]);
    expect(faults([first, readPage(1, null, [entry(2), entry(3)])], [demoCount])).to.deep.equal([]);
    expect(faults([first, readPage(2, null, [entry(2)])], [demoCount])).to.have.length(1);
    const cursorPages = [readPage({}, 1, [entry(1)]),
      readPage({ cursor: 'second-page' }, 2, [entry(2)]),
      readPage({ cursor: 'third-page' }, null, [entry(3)])];
    expect(faults(cursorPages, [demoCount])).to.deep.equal([]);
    expect(faults([cursorPages[0], cursorPages[2]], [demoCount])[0])
      .to.include('no complete journal reads');
  });

  it('checks the full denominator, and accepts a smaller denominator only with its own entries', function () {
    expect(faults([first, last], [{ ...demoCount, outOf: 2 }])).to.have.length(1);
    expect(faults([first, last], [{ ...demoCount, outOf: 2, subgroup: ['fixture-1', 'fixture-2'] }])).to.deep.equal([]);
    expect(faults([first, last], [{ ...demoCount, outOf: 2, subgroup: ['fixture-1', 'not-read'] }])[0])
      .to.include('outside its dates or subgroup');
  });
});

describe('Report proof average comparisons', function () {
  it('accepts a direction word without a repeated minus sign and never fills in an absent percent', function () {
    const conversation = {
      turns: [],
      calls: [{ name: 'get_medicine_history', answer: JSON.stringify({
        stretches: [{ comparedWithPrior: { word: 'worse', percent: -16 }, comparedWithAll: { word: 'little to go on', percent: null } }]
      }) }]
    };
    const review = { numbers: [], counts: [], comparisons: [] };
    const check = text => checkNumbers({ review, conversation, page: { text, numbers: [] } });
    expect(check('16% worse')).to.deep.equal([]);
    expect(check('+16% worse')).to.have.length(1);
    expect(check('0% little to go on')).to.have.length(1);
  });
});

describe('Report review entry labels', function () {
  it('shows the reviewer one short label for the same entry on overlapping pages', async function () {
    const conversation = {
      turns: [{ from: 'assistant', call: 1 }, { from: 'assistant', call: 2 }],
      calls: [{ number: 1, ...first }, { number: 2, ...readPage(1, null, [entry(2), entry(3)]) }]
    };
    const models = {
      async ask(role, { messages }) {
        expect(role).to.equal('reviewer');
        const transcript = messages[0].content.find(part => part.text?.startsWith('THE CONVERSATION')).text;
        const answers = [...transcript.matchAll(/ANSWER [12]: ([^\n]+)/g)].map(match => JSON.parse(match[1]));
        expect(answers[0].entries[1].journalEntryId).to.equal(answers[1].entries[0].journalEntryId);
        return { content: [{ type: 'tool_use', input: {
          numbers: [{ source: 'tool', call: 1, quote: '"journalEntryId":"entry-2","date":"2026-11-20"' }],
          counts: [{ definite: ['entry-2'], possible: [], subgroup: [] }]
        } }] };
      }
    };
    const found = await reviewReport({ models, criteria: '', modelImages: [], conversation, page: { images: [], markedText: '' } });
    expect(found.counts[0].definite).to.deep.equal([entry(2).journalEntryId]);
    expect(found.numbers[0].quote).to.include(`"journalEntryId":"${entry(2).journalEntryId}"`);
  });
});
