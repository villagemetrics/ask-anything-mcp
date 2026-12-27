/**
 * What a child took and when, from the family's own medicine records, by the rules the published
 * analysis uses (analysis-job-processor, src/data/medicationHistory.js; the app holds them too, in
 * src/utils/medicationHistory.ts). A record is one dose with its first and last day.
 *
 *   const records = begunRecords(medications, '2026-12-26');
 *   medicinesTakenOn(records, '2026-12-26')     // [{ name: 'Guanfacine', dosages: [{ time: 'am', amount: 1, unit: 'milligram' }] }]
 *   stretchesOf(records, '2026-12-26')          // [{ startDate, endDate, medicines }], oldest first, times without any left out
 *   takingNow(records, '2026-12-26')            // [{ name, dose, started, doseSince }]
 *   doseText(dosages)                           // '75 mg a day: 50 mg in the morning, 25 mg in the evening'
 *
 * A record with no first day, from before days were kept, counts on every day up to its last. What
 * begins with it has no known start, so its `startDate` is null.
 */
import { medicationNameKey } from '../utils/medicationHistory.js';
import { addDays } from './calendar.js';

const TIMES = ['am', 'midday', 'pm'];
const TIME_WORDS = { am: 'in the morning', midday: 'at midday', pm: 'in the evening' };
// The app's short words for a unit: [one, more than one]. A unit it has no word for shows as stored.
const UNIT_WORDS = {
  milligram: ['mg', 'mg'], microgram: ['mcg', 'mcg'], gram: ['g', 'g'], milliliter: ['ml', 'ml'], liter: ['l', 'l'],
  teaspoon: ['tsp', 'tsp'], tablespoon: ['tbsp', 'tbsp'], tablet: ['tablet', 'tablets'], chewableTablet: ['chewable tablet', 'chewable tablets'],
  capsule: ['capsule', 'capsules'], softgel: ['softgel', 'softgels'], drop: ['drop', 'drops'], scoop: ['scoop', 'scoops'],
  sachet: ['sachet', 'sachets'], serving: ['serving', 'servings'], cream: ['cream', 'cream'], gel: ['gel', 'gel'], ointment: ['ointment', 'ointment'],
  application: ['application', 'applications'], patch: ['patch', 'patches'], spray: ['spray', 'sprays'], puff: ['puff', 'puffs'],
  injection: ['injection', 'injections'], infusion: ['infusion', 'infusions'], unit: ['unit', 'units']
};
// Earlier than any record: where a stretch with no known first day begins.
const UNKNOWN_START = '0001-01-01';

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Drops the noise that adding decimals leaves (0.1 + 0.2), and nothing a dose is written with. */
const roundAmount = amount => Math.round(amount * 1e6) / 1e6;

/** Items with one medicine's names together, by name as the analysis matches them. */
export function groupByName(items) {
  const groups = new Map();
  for (const item of items) {
    const key = medicationNameKey(item.name);
    groups.set(key, [...(groups.get(key) || []), item]);
  }
  return groups;
}

/** A stored dose as a list of what is taken at each time of day. */
export const dosagesOf = dosages => TIMES.flatMap(time =>
  (dosages?.[time]?.amount > 0 ? [{ time, amount: dosages[time].amount, unit: dosages[time].unit }] : []));

const inOrder = dosages => [...dosages].sort((a, b) =>
  TIMES.indexOf(a.time) - TIMES.indexOf(b.time) || a.amount - b.amount || compare(a.unit, b.unit));

const signature = dosages => JSON.stringify(inOrder(dosages).map(({ time, amount, unit }) => [time, amount, unit]));

/** The day's total, or null when the units differ or one time of day has two doses recorded. */
function totalOf(dosages) {
  const [{ unit }] = dosages;
  const comparable = dosages.every(dosage => dosage.unit === unit) && new Set(dosages.map(({ time }) => time)).size === dosages.length;
  return comparable ? { amount: roundAmount(dosages.reduce((sum, { amount }) => sum + amount, 0)), unit } : null;
}

const amountText = ({ amount, unit }) => `${amount} ${UNIT_WORDS[unit]?.[amount > 1 ? 1 : 0] ?? unit}`;

export function doseText(dosages) {
  const times = inOrder(dosages).map(dosage => `${amountText(dosage)} ${TIME_WORDS[dosage.time]}`).join(', ');
  const total = dosages.length > 1 ? totalOf(dosages) : null;
  return total ? `${amountText(total)} a day: ${times}` : times;
}

/** How a dose differs from the one before: null, "new", or "up from", "down from" or "changed from" that dose. */
export function describeChange(dosages, before) {
  if (!before) return 'new';
  if (signature(dosages) === signature(before)) return null;
  const [total, previous] = [totalOf(dosages), totalOf(before)];
  const comparable = total && previous && total.unit === previous.unit && total.amount !== previous.amount;
  return `${!comparable ? 'changed' : total.amount > previous.amount ? 'up' : 'down'} from ${doseText(before)}`;
}

/** The records of a dose that has begun by a day. A planned one hasn't. */
export const begunRecords = (medications, day) => medications.filter(record =>
  dosagesOf(record.dosages).length > 0 && (!record.startDate || record.startDate <= day));

/** Whether a record gave its last day over to another of the same medicine, which started that day. */
const gaveWayTo = (record, next) => Boolean(record.endDate) && next.startDate === record.endDate &&
  ((record.startDate || '') < record.endDate || next.endDate !== record.endDate);

const covers = ({ startDate, endDate }, day) => (!startDate || startDate <= day) && (!endDate || endDate >= day);

/** One medicine's doses on a day, none when it wasn't taken. */
const dosagesOn = (records, day) => records
  .filter(record => covers(record, day))
  .filter((record, _, all) => !all.some(other => gaveWayTo(record, other)))
  .flatMap(({ dosages }) => dosagesOf(dosages));

/** The name on a medicine's newest record, which is the one the app shows. */
const newestName = records => [...records].sort((a, b) =>
  compare(a.startDate || '', b.startDate || '') || compare(a.endDate || '9999', b.endDate || '9999')).at(-1).name.trim();

export const medicinesTakenOn = (records, day) => [...groupByName(records).values()].flatMap(own => {
  const dosages = dosagesOn(own, day);
  return dosages.length ? [{ name: newestName(own), dosages }] : [];
});

/** Whether two lists hold the same medicines at the same doses. */
export const sameMedicines = (some, others) => some.length === others.length && some.every(({ name, dosages }) => {
  const other = others.find(each => medicationNameKey(each.name) === medicationNameKey(name));
  return other && signature(other.dosages) === signature(dosages);
});

/** Every period on the same medicines and doses through a day, oldest first, those with none included. */
function periodsOf(records, through) {
  const changes = records.flatMap(({ startDate, endDate }) => [startDate || UNKNOWN_START, endDate && addDays(endDate, 1)]);
  const periods = [];
  // What is taken can only change on these days.
  for (const day of [...new Set(changes)].filter(date => date && date <= through).sort()) {
    const medicines = medicinesTakenOn(records, day);
    const last = periods.at(-1);
    if (last && sameMedicines(last.medicines, medicines)) continue;
    if (last) last.endDate = addDays(day, -1);
    periods.push({ startDate: day, endDate: through, medicines });
  }
  return periods.map(period => ({ ...period, startDate: period.startDate === UNKNOWN_START ? null : period.startDate }));
}

export const stretchesOf = (records, through) => periodsOf(records, through).filter(({ medicines }) => medicines.length > 0);

/** What is taken on a day, with the first day of this unbroken time on each medicine and on its dose. */
export function takingNow(records, day) {
  return [...groupByName(records).values()].flatMap(own => {
    const periods = periodsOf(own, day);
    if (!periods.at(-1)?.medicines.length) return [];
    const [{ name, dosages }] = periods.at(-1).medicines;
    const lastBreak = periods.findLastIndex(({ medicines }) => medicines.length === 0);
    return [{ name, dose: doseText(dosages), started: periods[lastBreak + 1].startDate, doseSince: periods.at(-1).startDate }];
  });
}
