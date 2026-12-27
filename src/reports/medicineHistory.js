/**
 * Every stretch of time a child spent on the same medicines and doses, or on none, with its numbers
 * and its comparisons: what get_medicine_history answers, before it is cut into pages.
 *
 *   const history = await readMedicineHistory(apiClient, childId, 'America/New_York');
 *   //   { comparisons: 'ready', through, takingNow, changedSinceAnalysis, allMedicinesAverage, medicinesTaken, stretches }
 *
 * On medicine, an average, its entries and both percentages are the published analysis's own, so a
 * report and the app's PDF report say the same. The analysis has nothing on a time without medicine,
 * so those numbers are read here. "Today" is the day where the parent lives, or the UTC day with no
 * time zone. The analysis goes by the UTC day, which in an American evening is already tomorrow, so
 * its current stretch is cut back to today.
 */
import { addDays, daysThrough, later, todayIn } from './calendar.js';
import { asPrinted, compareAverages, wholePercent } from './comparisons.js';
import { describeAverage, describeScore, mapFew, readDayScores } from './dayScores.js';
import { medicationNameKey } from '../utils/medicationHistory.js';
import { begunRecords, describeChange, dosagesOf, doseText, groupByName, stretchesOf, takingNow } from './medicineRecords.js';

// Every range the analysis publishes carries the whole medicine history.
const PUBLISHED_RANGE = 'last_365_days';
const DASH = Object.freeze({ shows: 'dash' });

const dayOf = date => date.slice(0, 10);

/** The analysis's stretches, oldest first, or null when it is missing or lacks the counts a comparison needs. */
function publishedStretches(analysis) {
  const cocktails = analysis?.analysisData?.medicationEffectiveness?.cocktails;
  if (!cocktails?.length) return null;
  const counted = cocktails.every(({ journalEntryCount, dataCoveragePercentage }) =>
    typeof journalEntryCount === 'number' && typeof dataCoveragePercentage === 'number');
  if (!counted) return null;
  return cocktails.map(cocktail => ({
    startDate: dayOf(cocktail.startDate),
    endDate: dayOf(cocktail.endDate),
    current: cocktail.isCurrent,
    medicines: [...groupByName(cocktail.medications).values()]
      .map(doses => ({ name: doses[0].name, dosages: doses.flatMap(({ dosages }) => dosagesOf(dosages)) })),
    publishedDays: cocktail.durationDays,
    scoredDays: Math.round(cocktail.dataCoveragePercentage * cocktail.durationDays),
    entries: cocktail.journalEntryCount,
    average: cocktail.averageScore,
    percentFromPrior: cocktail.scoreChangePercentage === null ? null : wholePercent(cocktail.scoreChangePercentage),
    percentFromAll: cocktail.comparedToAveragePercentage === null ? null : wholePercent(cocktail.comparedToAveragePercentage)
  })).sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
}

/** The stretches on medicine with every time without any put between them, oldest first. */
function withTimesOff(onMedicine, firstScoredDay, through) {
  const timeOff = (startDate, endDate) => ({ startDate, endDate, current: endDate === through, medicines: [] });
  const all = [];
  const [first] = onMedicine;
  // Every record ended before it began, so nothing was ever taken.
  if (!first) return firstScoredDay === null ? [] : [timeOff(firstScoredDay, through)];
  if (firstScoredDay !== null && first.startDate !== null && firstScoredDay < first.startDate) {
    all.push(timeOff(firstScoredDay, addDays(first.startDate, -1)));
  }
  for (const stretch of onMedicine) {
    const before = all.at(-1);
    if (before && addDays(before.endDate, 1) < stretch.startDate) all.push(timeOff(addDays(before.endDate, 1), addDays(stretch.startDate, -1)));
    all.push(stretch);
  }
  const last = all.at(-1);
  if (last.endDate < through) all.push(timeOff(addDays(last.endDate, 1), through));
  return all;
}

/** What changed against the stretch just before, whether or not that one had any medicine. */
function describeMedicines(stretch, before) {
  const earlier = groupByName(before?.medicines || []);
  const now = groupByName(stretch.medicines);
  // With no known first day, nothing says the medicines were new then.
  const unknown = !before && (stretch.startDate === null || stretch.startUnknown);
  return {
    medicines: [...now].map(([key, [{ name, dosages }]]) => ({
      name, dose: doseText(dosages), change: unknown ? null : describeChange(dosages, earlier.get(key)?.[0].dosages)
    })),
    stopped: [...earlier].filter(([key]) => !now.has(key)).map(([, [{ name }]]) => name)
  };
}

/** The child's first scored day when it falls partway through a stretch. An unknown first day is before any score. */
const scoresBeganIn = ({ startDate, endDate }, firstScoredDay) =>
  (firstScoredDay !== null && (startDate === null || firstScoredDay > startDate) && firstScoredDay <= endDate ? firstScoredDay : null);

const withoutNumbers = (stretch, before, firstScoredDay) => ({
  startDate: stretch.startDate, endDate: stretch.endDate, current: stretch.current,
  days: stretch.startDate === null ? null : daysThrough(stretch.startDate, stretch.endDate),
  scoresSince: scoresBeganIn(stretch, firstScoredDay), scoredDays: null, entries: null, ...describeScore(null),
  ...describeMedicines(stretch, before), comparedWithPrior: null, comparedWithAll: null
});

/** A stretch as compareAverages counts it: only days from the family's first score on. */
function asSide({ startDate, endDate, scoredDays }, firstScoredDay, name) {
  const from = later(startDate, firstScoredDay);
  return { name, scoredDays, countedDays: from > endDate ? 0 : daysThrough(from, endDate), scoresBeganPartway: from !== startDate };
}

const named = (words, { startDate, startUnknown }) => (startUnknown ? words : `${words}, from ${startDate}`);

function compareStretch(stretch, onMedicine, firstScoredDay) {
  if (!stretch.medicines.length || onMedicine.length === 1) return { comparedWithPrior: DASH, comparedWithAll: DASH };
  const own = asSide(stretch, firstScoredDay);
  const prior = onMedicine[onMedicine.indexOf(stretch) - 1];
  // "All medicines" weighs each stretch by its published length, so one can make up most of it.
  const averaged = onMedicine.filter(({ average }) => average !== null);
  const allDays = averaged.reduce((sum, { publishedDays }) => sum + publishedDays, 0);
  const most = averaged.find(each => each !== stretch && each.publishedDays > allDays / 2);
  return {
    comparedWithPrior: prior ? compareAverages({
      percent: stretch.percentFromPrior,
      sides: [own, asSide(prior, firstScoredDay, named('the medicines before', prior))]
    }) : DASH,
    comparedWithAll: compareAverages({
      percent: stretch.percentFromAll,
      sides: most ? [own, asSide(most, firstScoredDay, named('the longest stretch', most))] : [own]
    })
  };
}

export async function readMedicineHistory(apiClient, childId, timeZone = null) {
  const now = todayIn(timeZone);
  const [recorded, scoresNow, analysis] = await Promise.all([
    apiClient.getMedications(childId, { analysisState: true }),
    readDayScores(apiClient, childId, []),
    apiClient.getAnalysisData(childId, PUBLISHED_RANGE, 'medications')
  ]);
  if (!Array.isArray(recorded?.medications) || typeof recorded.analysisIsCurrent !== 'boolean') {
    throw new Error('The medicine records could not be read. Try again.');
  }
  const records = begunRecords(recorded.medications, now);
  const { firstScoredDay } = scoresNow;
  const published = publishedStretches(analysis);
  const base = {
    comparisons: 'ready', through: now, takingNow: takingNow(records, now), changedSinceAnalysis: false,
    allMedicinesAverage: null, medicinesTaken: groupByName(records).size, stretches: []
  };
  if (!records.length) return { ...base, comparisons: 'no_medicines', through: null };
  if (firstScoredDay === null || !published) {
    const onMedicine = stretchesOf(records, now).map(stretch => ({ ...stretch, current: stretch.endDate === now }));
    const all = withTimesOff(onMedicine, firstScoredDay, now);
    return {
      ...base, comparisons: firstScoredDay === null ? 'no_scores' : 'not_ready',
      stretches: all.map((stretch, index) => withoutNumbers(stretch, all[index - 1], firstScoredDay)).reverse()
    };
  }

  const changedSinceAnalysis = !recorded.analysisIsCurrent;
  const last = published.at(-1);
  // A record with no first day: the analysis has to start it somewhere, and that day means nothing.
  const undated = new Set(records.filter(({ startDate }) => !startDate).map(({ name }) => medicationNameKey(name)));
  published[0].startUnknown = published[0].medicines.some(({ name }) => undated.has(medicationNameKey(name)));
  // While the records have moved on, the stretches cover only the days the analysis did.
  const through = !changedSinceAnalysis ? now : last.current ? last.endDate : dayOf(analysis.analysisMeta.generatedOn);
  if (last.current) last.endDate = later(last.startDate, through);
  const all = withTimesOff(published, firstScoredDay, through);
  const timesOff = all.filter(({ medicines }) => !medicines.length);
  const [offScores] = await Promise.all([
    timesOff.length ? readDayScores(apiClient, childId, timesOff) : null,
    mapFew(timesOff, async stretch => { stretch.entries = await countEntries(apiClient, childId, stretch); })
  ]);
  const stretches = all.map((stretch, index) => {
    const { startDate, endDate, current, medicines, startUnknown } = stretch;
    if (!medicines.length) {
      const scores = offScores.on(day => day >= startDate && day <= endDate).map(({ score }) => score);
      Object.assign(stretch, describeAverage(scores));
    }
    return {
      startDate: startUnknown ? null : startDate, endDate, current, days: startUnknown ? null : daysThrough(startDate, endDate),
      scoresSince: scoresBeganIn(stretch, firstScoredDay),
      scoredDays: stretch.scoredDays, entries: stretch.entries, ...describeScore(stretch.average),
      ...describeMedicines(stretch, all[index - 1]),
      ...compareStretch(stretch, published, firstScoredDay)
    };
  });
  return {
    ...base, through, changedSinceAnalysis, stretches: stretches.reverse(),
    allMedicinesAverage: asPrinted(analysis.analysisData.medicationEffectiveness.overallAverageScore)
  };
}

async function countEntries(apiClient, childId, { startDate, endDate }) {
  const { total } = await apiClient.listJournalEntries(childId, { startDate, endDate, limit: 1 });
  if (!Number.isInteger(total)) throw new Error('The journal entries could not be counted. Try again.');
  return total;
}
