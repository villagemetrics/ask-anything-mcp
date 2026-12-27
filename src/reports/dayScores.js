/**
 * A child's daily scores over any length of time, read from the API 400 days at a time and once per
 * day, whatever ranges are asked for.
 *
 *   const scores = await readDayScores(apiClient, childId, [{ startDate, endDate }, …]);
 *   scores.firstScoredDay                 // the child's first ever, or null
 *   scores.on(day => day >= '2026-10-01') // [{ date, score, people }], oldest first
 */
import { addDays, daysThrough, earlier, later, MAX_DAYS, requireDate, today } from './calendar.js';
import { asPrinted, averageOf, meaningOf, placeOnScale } from './comparisons.js';

const READS_AT_ONCE = 4;

/** Runs `work` on each item, a few at a time, and resolves with the results in order. */
export async function mapFew(items, work) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

/** The fewest reads that cover every range, each of at most 400 days. */
function readsFor(ranges) {
  const merged = [];
  for (const { startDate, endDate } of [...ranges].sort((a, b) => (a.startDate < b.startDate ? -1 : 1))) {
    const last = merged.at(-1);
    if (last && startDate <= addDays(last.endDate, 1)) last.endDate = later(last.endDate, endDate);
    else merged.push({ startDate, endDate });
  }
  return merged.flatMap(({ startDate, endDate }) =>
    Array.from({ length: Math.ceil(daysThrough(startDate, endDate) / MAX_DAYS) }, (_, index) => {
      const from = addDays(startDate, index * MAX_DAYS);
      return { startDate: from, endDate: earlier(addDays(from, MAX_DAYS - 1), endDate) };
    }));
}

function checked(answer) {
  if (!Array.isArray(answer?.days) || answer.firstScoredDay === undefined) throw new Error('The scores could not be read. Try again.');
  return answer;
}

export async function readDayScores(apiClient, childId, ranges) {
  const read = async ({ startDate, endDate }) => checked(await apiClient.getDayScores(childId, startDate, endDate));
  // One day's read says when scores began, so no time is spent on the years before.
  const now = today();
  const { firstScoredDay } = await read({ startDate: now, endDate: now });
  if (firstScoredDay !== null) requireDate('The first scored day', firstScoredDay);
  const scored = firstScoredDay === null ? [] : ranges
    .map(({ startDate, endDate }) => ({ startDate: later(startDate, firstScoredDay), endDate }))
    .filter(({ startDate, endDate }) => startDate <= endDate);
  const days = (await mapFew(readsFor(scored), read)).flatMap(answer => answer.days);
  return { firstScoredDay, on: includes => days.filter(({ date }) => includes(date)) };
}

/** A score as an answer gives it: to one decimal, its words, and its place on the drawn scale. */
export const describeScore = score => ({ average: asPrinted(score), meaning: meaningOf(score), onScale: placeOnScale(score) });

/** The average of some days' scores, and how many days are behind it. */
export const describeAverage = scores => ({ ...describeScore(averageOf(scores)), scoredDays: scores.length });
