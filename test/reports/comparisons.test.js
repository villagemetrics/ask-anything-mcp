// The rules behind a report's words, each row at its edges (AC-REPORT-02, AC-PAGE-02, AC-REPORT-14).
import { expect } from 'chai';
import { chanceOfGap, compareAverages, compareCounts, meaningOf, percentBetween, placeOnScale, wholePercent } from '../../src/reports/comparisons.js';

const side = (scoredDays, countedDays, more = {}) => ({ scoredDays, countedDays, scoresBeganPartway: false, ...more });
const compare = (percent, ...sides) => compareAverages({ percent, sides });

describe('Report comparisons', function () {
  it('AC-REPORT-02: an average reads as one of four words, and within a tenth of halfway as between two', function () {
    const words = {
      1: 'very difficult day', 1.3: 'very difficult day', 1.4: 'between very difficult and hard', 1.6: 'between very difficult and hard', 1.7: 'hard day',
      2.3: 'hard day', 2.4: 'between hard and good', 2.6: 'between hard and good', 2.7: 'good day',
      3.3: 'good day', 3.4: 'between good and excellent', 3.6: 'between good and excellent', 3.7: 'excellent day', 4: 'excellent day'
    };
    for (const [score, meaning] of Object.entries(words)) expect(meaningOf(Number(score)), score).to.equal(meaning);
    // Read from the average as it is printed, not from what was rounded away.
    expect(meaningOf(2.349)).to.equal('hard day');
    expect(meaningOf(2.36)).to.equal('between hard and good');
    expect(meaningOf(null)).to.equal(null);
    expect([1, 2.2, 2.349, 2.5, 4, null].map(placeOnScale)).to.deep.equal(['12.5%', '42.5%', '45%', '50%', '87.5%', null]);
  });

  it('AC-PAGE-02: the first row that fits decides the word', function () {
    const plenty = side(60, 60);
    expect(compare(23, plenty, plenty)).to.deep.equal({ percent: 23, word: 'better' });
    expect(compare(-23, plenty, plenty)).to.deep.equal({ percent: -23, word: 'worse' });
    // Under 20 days, or scores on fewer than half of them, comes before every other row.
    for (const thin of [side(19, 19), side(19, 40)]) expect(compare(23, plenty, thin).word).to.equal('little to go on');
    expect(compare(0, side(19, 19), plenty).word).to.equal('little to go on');
    for (const enough of [side(20, 20), side(20, 40)]) expect(compare(23, plenty, enough).word).to.equal('better');
    for (const percent of [0, 5, -5]) expect(compare(percent, side(20, 20), plenty)).to.deep.equal({ percent, word: 'similar' });
    for (const percent of [6, 10, -6, -10]) {
      expect(compare(percent, side(59, 60), plenty).word, percent).to.equal('little to go on');
      expect(compare(percent, plenty, plenty).word, percent).to.equal(percent > 0 ? 'better' : 'worse');
    }
    expect(compare(11, side(20, 20), plenty).word).to.equal('better');
  });

  it('AC-PAGE-02: says which days are behind a gray result, and gives no percent when a side has no scores', function () {
    const plenty = side(60, 60);
    expect(compare(12, side(12, 40), plenty).why).to.equal('scores on 12 of 40 days');
    expect(compare(12, side(12, 40, { scoresBeganPartway: true }), plenty).why).to.equal('scores on 12 of the 40 days since scores began');
    expect(compare(8, side(38, 70), side(35, 36, { name: 'second' })).why).to.equal('scores on 38 of 70 days; second: scores on 35 of 36 days');
    expect(compare(null, side(0, 30, { name: 'first' }), plenty)).to.deep.equal({ percent: null, word: 'little to go on', why: 'first: scores on 0 of 30 days' });
    expect(compare(null, side(0, 0), plenty).why).to.equal('no days since scores began');
  });

  it('works out a percent as the second average against the first, whole and never minus zero', function () {
    expect(percentBetween(2.5, 3)).to.equal(20);
    expect(percentBetween(3, 2.5)).to.equal(-17);
    expect(percentBetween(null, 3)).to.equal(null);
    expect(Object.is(wholePercent(-0.001), 0)).to.equal(true);
  });

  it('AC-REPORT-14: two counts get a word only when chance alone would do it less than 1 time in 5', function () {
    // RULE-006's own example: about 1 time in 6.
    expect(chanceOfGap({ times: 11, outOf: 58 }, { times: 4, outOf: 50 })).to.be.closeTo(0.165, 0.005);
    expect(compareCounts({ times: 11, outOf: 58 }, { times: 4, outOf: 50 })).to.deep.equal({ firstPercent: 19, secondPercent: 8, clear: true, direction: 'less' });
    expect(compareCounts({ times: 8, outOf: 58 }, { times: 3, outOf: 50 })).to.deep.equal({ firstPercent: 14, secondPercent: 6, clear: false, direction: 'less' });
    expect(compareCounts({ times: 5, outOf: 58 }, { times: 11, outOf: 50 })).to.include({ clear: true, direction: 'more' });
    expect(compareCounts({ times: 8, outOf: 60 }, { times: 8, outOf: 50 })).to.include({ clear: false, direction: 'more' });
    expect(compareCounts({ times: 0, outOf: 50 }, { times: 0, outOf: 50 })).to.deep.equal({ firstPercent: 0, secondPercent: 0, clear: false, direction: 'same' });
    expect(compareCounts({ times: 0, outOf: 0 }, { times: 4, outOf: 50 })).to.deep.equal({ firstPercent: null, secondPercent: 8, clear: false, direction: 'same' });
    // Chance alone gives each of these gaps exactly 1 time in 5, which is not less than that.
    for (const [first, second] of [[[1, 1], [0, 4]], [[2, 7], [0, 8]], [[5, 8], [8, 8]], [[3, 6], [0, 4]]]) {
      const [one, other] = [first, second].map(([times, outOf]) => ({ times, outOf }));
      expect(compareCounts(one, other).clear, `${first} against ${second}`).to.equal(false);
      expect(compareCounts(other, one).clear, `${second} against ${first}`).to.equal(false);
    }
    // A textbook table: Fisher's tea tasting, 3 of 4 against 1 of 4.
    expect(chanceOfGap({ times: 3, outOf: 4 }, { times: 1, outOf: 4 })).to.be.closeTo(0.4857, 0.0001);
    // Far into the tail, and with large totals.
    expect(chanceOfGap({ times: 900, outOf: 2000 }, { times: 100, outOf: 2000 })).to.be.lessThan(1e-100);
  });
});
