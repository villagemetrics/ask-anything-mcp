/**
 * The rules a report's numbers follow, worked out here so that no assistant does arithmetic: a
 * score's meaning in words, when one average may be called better or worse than another, and when two
 * counts differ by more than chance.
 *
 *   meaningOf(2.4)                                     // 'between hard and good'
 *   placeOnScale(2.4)                                  // '47.5%'
 *   compareAverages({ percent: 23, sides })            // { percent: 23, word: 'better' }
 *   compareCounts({ times: 11, outOf: 58 }, { times: 4, outOf: 50 })
 *   //   { firstPercent: 19, secondPercent: 8, clear: true, direction: 'less' }
 *
 * The rules are AC-REPORT-02, AC-PAGE-02 and AC-REPORT-14 of the Make Reports with Claude PRD.
 */

const WORDS = ['very difficult', 'hard', 'good', 'excellent'];
const FEWEST_DAYS = 20;
const FEWEST_SCORED_DAYS_FOR_A_SMALL_CHANGE = 60;
const SIMILAR_PERCENT = 5;
const SMALL_PERCENT = 10;
const CHANCE = 0.2;
// Far more than the last digits chanceOfGap can be off by, so that exactly 1 in 5 is never read as less.
const CHANCE_ROUNDING = 1e-9;

/** A score as a report prints it, to one decimal, or null when there is none. */
export const asPrinted = score => (score === null ? null : Number(score.toFixed(1)));

export const averageOf = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

/** What a score says in words, read from it as printed. Within a tenth of halfway it is between two words. */
export function meaningOf(score) {
  if (score === null) return null;
  const tenths = Math.round(asPrinted(score) * 10);
  const below = Math.floor(tenths / 10);
  const rest = tenths % 10;
  if (rest >= 4 && rest <= 6) return `between ${WORDS[below - 1]} and ${WORDS[below]}`;
  return `${WORDS[(rest < 4 ? below : below + 1) - 1]} day`;
}

/** How far along a drawn 1 to 4 scale a score sits, as printed: each whole number is the middle of its quarter. */
export const placeOnScale = score => (score === null ? null : `${(Math.round(asPrinted(score) * 10) - 5) * 2.5}%`);

/** How far the second average is above or below the first, as a whole percent, or null when either is missing. */
export function percentBetween(first, second) {
  return first === null || second === null ? null : wholePercent((second - first) / first);
}

/** 0.23 is 23. Never the -0 that rounding a small negative number gives. */
export const wholePercent = share => Math.round(share * 100) || 0;

/** How many days of a side had a score: "scores on 12 of the 40 days since scores began". */
function coverageOf({ name, scoredDays, countedDays, scoresBeganPartway }) {
  const days = countedDays === 0 ? 'no days since scores began'
    : `scores on ${scoredDays} of ${scoresBeganPartway ? `the ${countedDays} days since scores began` : `${countedDays} days`}`;
  return name ? `${name}: ${days}` : days;
}

/**
 * One average against another, by the first row of the table in AC-PAGE-02 that fits. The caller
 * decides the rows that show a dash.
 *
 * @param {Object} comparison
 * @param {number|null} comparison.percent - a whole percent, or null when a side has no scores
 * @param {Array<Object>} comparison.sides - every stretch of days that must have enough scores:
 *   `scoredDays`; `countedDays`, those from the family's first score on; `scoresBeganPartway`, when
 *   that leaves some out; and `name`, said before its days when the reader couldn't tell which it is
 */
export function compareAverages({ percent, sides }) {
  const thin = sides.filter(({ scoredDays, countedDays }) => countedDays < FEWEST_DAYS || scoredDays < countedDays / 2);
  const little = because => ({ percent, word: 'little to go on', why: because.map(coverageOf).join('; ') });
  if (thin.length || percent === null) return little(thin.length ? thin : sides);
  const size = Math.abs(percent);
  if (size <= SIMILAR_PERCENT) return { percent, word: 'similar' };
  const few = sides.filter(({ scoredDays }) => scoredDays < FEWEST_SCORED_DAYS_FOR_A_SMALL_CHANGE);
  if (size <= SMALL_PERCENT && few.length) return little(few);
  return { percent, word: percent > 0 ? 'better' : 'worse' };
}

const logFactorials = [0];
function logFactorial(n) {
  for (let i = logFactorials.length; i <= n; i++) logFactorials[i] = logFactorials[i - 1] + Math.log(i);
  return logFactorials[n];
}
const logChoose = (n, k) => logFactorial(n) - logFactorial(k) - logFactorial(n - k);

/** The two-sided Fisher's exact test: how often chance alone gives two counts at least this far apart. */
export function chanceOfGap(first, second) {
  const times = first.times + second.times;
  const all = logChoose(first.outOf + second.outOf, times);
  const chanceOf = k => Math.exp(logChoose(first.outOf, k) + logChoose(second.outOf, times - k) - all);
  // Two splits as likely as each other can differ in their last digits.
  const seen = chanceOf(first.times) * (1 + 1e-7);
  let chance = 0;
  for (let k = Math.max(0, times - second.outOf); k <= Math.min(first.outOf, times); k++) {
    const each = chanceOf(k);
    if (each <= seen) chance += each;
  }
  return Math.min(1, chance);
}

export function compareCounts(first, second) {
  const shareOf = ({ times, outOf }) => (outOf ? times / outOf : null);
  const [before, after] = [shareOf(first), shareOf(second)];
  const comparable = before !== null && after !== null;
  return {
    firstPercent: before === null ? null : wholePercent(before),
    secondPercent: after === null ? null : wholePercent(after),
    clear: comparable && chanceOfGap(first, second) < CHANCE - CHANCE_ROUNDING,
    direction: !comparable || before === after ? 'same' : after > before ? 'more' : 'less'
  };
}
