/**
 * A child's stored medication entries, read by the same rules as the app's screens
 * (app-frontend, src/utils/medicationHistory.ts) and the analysis (analysis-job-processor,
 * src/data/medicationHistory.js). An entry is one dose with its first and last day.
 *
 * Every day is a stored YYYY-MM-DD calendar day, never moved through a time zone.
 */

const DAY = 86400000;
const dayOf = date => date.slice(0, 10);

/** Today by UTC: the family's own date nearly all day in the United States. */
export const today = () => new Date().toISOString().slice(0, 10);

/** A stored day as people write it: "2026-12-04T00:00:00Z" is "12/4/2026". */
export const formatDay = date => {
  const [year, month, day] = dayOf(date).split('-').map(Number);
  return `${month}/${day}/${year}`;
};

/** The number of days from one day through another, both included. */
export const daysThrough = (first, last) => Math.round((Date.parse(dayOf(last)) - Date.parse(dayOf(first))) / DAY) + 1;

/** Two names are the same medication after trimming, collapsing inner spaces and ignoring capitals. */
export const medicationNameKey = name => name.trim().replace(/\s+/g, ' ').toLowerCase();

const dosageAt = (dosages, time) => (dosages?.[time]?.amount > 0 ? dosages[time] : null);

/** A dose's amount and unit at each time of day. */
export const dosageByTime = dosages => ({
  morning: dosageAt(dosages, 'am'),
  midday: dosageAt(dosages, 'midday'),
  evening: dosageAt(dosages, 'pm')
});

/**
 * Every dose in the history, newest first, saying which are taken now. An entry counts from its first
 * day through its last. When one ends on the day another of the same medication starts, only the newer
 * counts that day, unless both started and ended on it. So a dose that lasted only the day the next one
 * started has ended, after 0 days. An entry with no first day was recorded before days were.
 * @param {Array<Object>} entries - The entries as the API lists them
 * @param {string} now - Today, YYYY-MM-DD
 * @returns {Array<Object>} Each with `name`, the newest entry's; `status`; `startDate` and `endDate`,
 *   null when there is none; `durationDays`, through today for a dose taken now and null when it
 *   can't be counted; and `dosages` by time of day
 */
export function describeDoses(entries, now) {
  const starts = entry => entry.startDate || '';
  const oldestFirst = [...entries].sort((a, b) =>
    starts(a).localeCompare(starts(b)) || (a.endDate || '9999').localeCompare(b.endDate || '9999'));
  const byMedication = new Map();
  for (const entry of oldestFirst) {
    const key = medicationNameKey(entry.name);
    byMedication.set(key, [...(byMedication.get(key) || []), entry]);
  }

  return oldestFirst.reverse().flatMap(entry => {
    const dosages = dosageByTime(entry.dosages);
    if (!Object.values(dosages).some(Boolean)) return [];
    const medication = byMedication.get(medicationNameKey(entry.name));
    const handedOver = entry.endDate && medication.some(other =>
      other.startDate === entry.endDate && (starts(entry) < entry.endDate || other.endDate !== entry.endDate));
    const lastDay = handedOver ? new Date(Date.parse(entry.endDate) - DAY).toISOString().slice(0, 10) : entry.endDate;
    const endDate = lastDay && lastDay < starts(entry) ? entry.startDate : lastDay;
    const status = starts(entry) > now ? 'Planned, not started yet' : lastDay && lastDay < now ? 'Ended' : 'Currently taking';
    const countedThrough = { Ended: lastDay, 'Currently taking': now }[status];
    return [{
      name: medication[medication.length - 1].name,
      status,
      startDate: entry.startDate ? formatDay(entry.startDate) : null,
      endDate: endDate ? formatDay(endDate) : null,
      durationDays: entry.startDate && countedThrough ? daysThrough(entry.startDate, countedThrough) : null,
      dosages
    }];
  });
}
