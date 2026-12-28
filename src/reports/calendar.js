/**
 * Calendar days as the report tools take and give them: YYYY-MM-DD, both ends included, never
 * moved through a time zone.
 *
 *   requireDates('2026-10-01', '2026-12-26');     // throws, saying what to send, for a day that doesn't exist
 *   addDays('2026-12-31', 1)                      // '2027-01-01'
 *   weekdayOf('2026-12-26')                       // 'Saturday'
 */
export { daysThrough, today } from '../utils/medicationHistory.js';
import { daysThrough, today } from '../utils/medicationHistory.js';

/** The most days one answer covers, and the most the API gives in one read. */
export const MAX_DAYS = 400;
export const WEEKDAYS = Object.freeze(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);

const DAY_MS = 86400000;

export const addDays = (day, count) => new Date(Date.parse(day) + count * DAY_MS).toISOString().slice(0, 10);
export const weekdayOf = day => WEEKDAYS[new Date(Date.parse(day)).getUTCDay()];
/** Today where a person lives, or by UTC when their time zone isn't known. */
export const todayIn = timeZone => (timeZone ? new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()) : today());
export const later = (a, b) => (a > b ? a : b);
export const earlier = (a, b) => (a < b ? a : b);

export function requireDate(name, value) {
  const exists = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value)) && new Date(Date.parse(value)).toISOString().slice(0, 10) === value;
  if (!exists) throw new Error(`${name} must be a date that exists, written YYYY-MM-DD, such as 2026-12-05.`);
}

export function requireDates(startDate, endDate) {
  requireDate('startDate', startDate);
  requireDate('endDate', endDate);
  if (startDate > endDate) throw new Error('startDate is after endDate. Send the earlier day as startDate.');
}

export function requireShortRange(startDate, endDate) {
  requireDates(startDate, endDate);
  if (daysThrough(startDate, endDate) > MAX_DAYS) {
    throw new Error(`Those dates cover more than ${MAX_DAYS} days. Ask for ${MAX_DAYS} days or fewer at a time.`);
  }
}
