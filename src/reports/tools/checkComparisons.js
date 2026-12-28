import { addDays, daysThrough, requireDate, requireDates, today, weekdayOf, WEEKDAYS } from '../calendar.js';
import { averageOf, compareAverages, compareCounts, percentBetween } from '../comparisons.js';
import { describeAverage, readDayScores } from '../dayScores.js';
import { loadReportTexts } from '../reportTexts.js';

const MOST_AT_ONCE = 40;
const LONGEST_NAME = 200;
const LARGEST_COUNT = 100_000;
const LONGEST_RANGE_DAYS = 20 * 366;

const NAME = { type: 'string', maxLength: LONGEST_NAME, description: 'What is compared, such as "hitting"' };
const COUNT = {
  type: 'object',
  properties: { times: { type: 'integer', minimum: 0 }, outOf: { type: 'integer', minimum: 0 } },
  required: ['times', 'outOf']
};
const DAYS = {
  type: 'object',
  description: 'Either startDate and endDate, both included, with any days to keep or leave out; or a list of dates.',
  properties: {
    startDate: { type: 'string', description: 'First day, YYYY-MM-DD' },
    endDate: { type: 'string', description: 'Last day, YYYY-MM-DD' },
    weekdays: { type: 'array', items: { type: 'string', enum: [...WEEKDAYS] }, description: 'Only these days of the week' },
    except: { type: 'array', items: { type: 'string' }, description: 'Dates to leave out' },
    dates: { type: 'array', items: { type: 'string' }, description: 'Exactly these dates' }
  }
};
const pairOf = side => ({
  type: 'array', maxItems: MOST_AT_ONCE,
  items: { type: 'object', properties: { name: NAME, first: side, second: side }, required: ['name', 'first', 'second'] }
});

/** Says whether two counts, or the average scores of two sets of days, differ enough for a report to say so. */
export class CheckComparisonsTool {
  constructor(context) {
    this.context = context;
  }

  static get definition() {
    return {
      name: 'check_comparisons',
      description: loadReportTexts().descriptionFor('check_comparisons'),
      inputSchema: { type: 'object', properties: { counts: pairOf(COUNT), averages: pairOf(DAYS) } }
    };
  }

  async execute({ counts = [], averages = [] }, session) {
    if (![counts, averages].every(Array.isArray) || !(counts.length + averages.length)) {
      throw new Error('Send counts or averages, each a list of things to compare.');
    }
    if (Math.max(counts.length, averages.length) > MOST_AT_ONCE) throw new Error(`Send at most ${MOST_AT_ONCE} counts and ${MOST_AT_ONCE} averages at a time.`);
    for (const { name } of [...counts, ...averages]) {
      if (typeof name !== 'string' || !name.trim() || name.length > LONGEST_NAME) throw new Error('Give each comparison a short name.');
    }
    const { childId } = this.context.sessionManager.getSelectedChild(session.sessionId);
    for (const { name, first, second } of counts) [first, second].forEach(count => requireCount(name, count));
    const sides = averages.map(({ name, first, second }) => [first, second].map(days => resolveDays(name, days)));
    const scores = averages.length ? await readDayScores(this.context.apiClient, childId, sides.flat().map(({ range }) => range)) : null;

    return JSON.stringify({
      counts: counts.map(({ name, first, second }) => ({ name, ...compareCounts(first, second) })),
      averages: averages.map(({ name }, index) => ({ name, ...compareDays(sides[index], scores) }))
    });
  }
}

function requireCount(name, count) {
  const whole = value => Number.isInteger(value) && value >= 0 && value <= LARGEST_COUNT;
  if (!whole(count?.times) || !whole(count?.outOf)) throw new Error(`In "${name}", times and outOf must be whole numbers, such as 11 and 58.`);
  if (count.times > count.outOf) throw new Error(`In "${name}", times is larger than outOf. Send how many entries mention it as times and how many were read as outOf.`);
}

/** Days still to come would count as days without a score, and a mistyped year as thousands of them. */
function requirePastRange(startDate, endDate) {
  // One day past the UTC day, for a family whose day begins before it.
  if (endDate > addDays(today(), 1)) throw new Error(`${endDate} is still to come. Send days up to today.`);
  if (daysThrough(startDate, endDate) > LONGEST_RANGE_DAYS) throw new Error('those dates cover more than 20 years. Check the year.');
}

/** Which days one side means: the range that holds them all, and whether a day in it counts. */
function resolveDays(name, days) {
  const inComparison = check => {
    try {
      return check();
    } catch (error) {
      throw new Error(`In "${name}": ${error.message}`);
    }
  };
  return inComparison(() => {
    if (Array.isArray(days?.dates)) {
      if (!days.dates.length) throw new Error('dates is empty. Send at least one date.');
      if (days.startDate || days.endDate || days.weekdays || days.except) throw new Error('send either dates alone, or startDate and endDate.');
      days.dates.forEach(date => requireDate('Each of dates', date));
      const dates = [...new Set(days.dates)].sort();
      requirePastRange(dates[0], dates.at(-1));
      return { range: { startDate: dates[0], endDate: dates.at(-1) }, includes: day => dates.includes(day), dates };
    }
    const { startDate, endDate, weekdays = WEEKDAYS, except = [] } = days || {};
    requireDates(startDate, endDate);
    requirePastRange(startDate, endDate);
    if (!Array.isArray(weekdays) || !weekdays.length || !weekdays.every(day => WEEKDAYS.includes(day))) {
      throw new Error(`weekdays must be a list of ${WEEKDAYS.join(', ')}.`);
    }
    if (!Array.isArray(except)) throw new Error('except must be a list of dates.');
    except.forEach(date => requireDate('Each date in except', date));
    const leftOut = new Set(except);
    const includes = day => day >= startDate && day <= endDate && weekdays.includes(weekdayOf(day)) && !leftOut.has(day);
    const dates = Array.from({ length: daysThrough(startDate, endDate) }, (_, index) => addDays(startDate, index)).filter(includes);
    if (!dates.length) throw new Error('no day is left to compare. Change the dates, weekdays or except.');
    return { range: { startDate, endDate }, includes, dates };
  });
}

function compareDays(sides, scores) {
  const [first, second] = sides.map(({ includes, dates }) => {
    const own = scores.on(includes).map(({ score }) => score);
    const countedDays = scores.firstScoredDay === null ? 0 : dates.filter(date => date >= scores.firstScoredDay).length;
    return { own, days: dates.length, countedDays };
  });
  const asSide = (name, { own, days, countedDays }) => ({ name, scoredDays: own.length, countedDays, scoresBeganPartway: countedDays < days });
  const describe = ({ own, days }) => ({ ...describeAverage(own), days });
  return {
    first: describe(first),
    second: describe(second),
    comparison: compareAverages({
      percent: percentBetween(averageOf(first.own), averageOf(second.own)),
      sides: [asSide('first', first), asSide('second', second)]
    })
  };
}
