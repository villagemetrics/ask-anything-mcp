import { expect } from 'chai';
import { checkNumbers } from '../../hosted/report-proof/review.js';

const START = '2026-11-01';
const END = '2026-11-30';
const entry = number => ({ journalEntryId: `entry-${number}`, date: '2026-11-20' });
const page = { text: '', numbers: [{ id: 1, token: '2' }] };
const printedCount = { ids: [1], source: 'count' };
const demoCount = {
  ids: [1], subject: 'a hard night', known: '', startDate: START, endDate: END,
  times: 2, outOf: 3, definite: ['entry-1'], possible: ['entry-2'], subgroup: []
};

function readPage(offset, nextOffset, entries) {
  return {
    name: 'read_journal_entries', input: { offset },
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
  });

  it('checks the full denominator, and accepts a smaller denominator only with its own entries', function () {
    expect(faults([first, last], [{ ...demoCount, outOf: 2 }])).to.have.length(1);
    expect(faults([first, last], [{ ...demoCount, outOf: 2, subgroup: ['entry-1', 'entry-2'] }])).to.deep.equal([]);
    expect(faults([first, last], [{ ...demoCount, outOf: 2, subgroup: ['entry-1', 'not-read'] }])[0])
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
