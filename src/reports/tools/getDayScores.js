import { MAX_ANSWER_CHARACTERS } from '../answerPage.js';
import { addDays, daysThrough, requireShortRange, weekdayOf } from '../calendar.js';
import { asPrinted, averageOf } from '../comparisons.js';
import { describeAverage, readDayScores } from '../dayScores.js';
import { loadReportTexts } from '../reportTexts.js';
import { readVillage } from '../village.js';

/** Items in groups by a key, in the order each key first comes. */
function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) || []), item]);
  return [...groups];
}

/** The child's score for each day of a range, with every average a report shows already worked out. */
export class GetDayScoresTool {
  constructor(context) {
    this.context = context;
  }

  static get definition() {
    return {
      name: 'get_day_scores',
      description: loadReportTexts().descriptionFor('get_day_scores'),
      inputSchema: {
        type: 'object',
        properties: {
          startDate: { type: 'string', description: 'First day, YYYY-MM-DD' },
          endDate: { type: 'string', description: 'Last day, included, YYYY-MM-DD. At most 400 days.' }
        },
        required: ['startDate', 'endDate']
      }
    };
  }

  async execute({ startDate, endDate }, session) {
    requireShortRange(startDate, endDate);
    const { apiClient, sessionManager } = this.context;
    const { childId, childName } = sessionManager.getSelectedChild(session.sessionId);
    const [village, scores] = await Promise.all([readVillage(apiClient, childId), readDayScores(apiClient, childId, [{ startDate, endDate }])]);
    const days = scores.on(() => true);
    const scoresOf = group => group.map(({ score }) => score);

    const ratings = days.flatMap(({ people }) => people).filter(({ userId }) => village.has(userId));
    const answer = JSON.stringify({
      childName, startDate, endDate,
      ...describeAverage(scoresOf(days)),
      days: daysThrough(startDate, endDate),
      byPerson: groupBy(ratings, ({ userId }) => userId)
        .map(([userId, own]) => ({ ...village.get(userId), ...describeAverage(scoresOf(own)) }))
        .sort((a, b) => b.scoredDays - a.scoredDays),
      byMonth: groupBy(days, ({ date }) => date.slice(0, 7)).map(([month, own]) => ({ month, ...describeAverage(scoresOf(own)) })),
      byWeek: groupBy(days, ({ date }) => Math.floor((daysThrough(startDate, date) - 1) / 7)).map(([week, own]) => ({
        startDate: addDays(startDate, week * 7), average: asPrinted(averageOf(scoresOf(own))), scoredDays: own.length
      })),
      scores: days.map(({ date, score }) => ({ date, weekday: weekdayOf(date), score: asPrinted(score) }))
    });
    if (answer.length >= MAX_ANSWER_CHARACTERS) throw new Error('That is too much for one answer. Ask for fewer days.');
    return answer;
  }
}
