/**
 * The period one email import searches, and the times it reads from mail. Pure logic, no
 * network. Every calendar rule here runs in the importer's own IANA time zone, which the
 * VillageMetrics app records with the approval from the parent's device.
 *
 *   const timeZone = resolveApprovalTimeZone(grant.timeZone);  // throws when the approval has no zone name
 *   const period = computeSearchPeriod({ requestInstant: new Date(), timeZone });            // last three months
 *   const named = computeSearchPeriod({ requestInstant, timeZone, periodStart: '2026-06-01', periodEnd: '2026-08-31' });
 *   //   -> { receivedFrom, receivedThrough, gmailSearchTerm, periodShortened }
 *   //   -> { refused: 'older_than_a_year' } when the named period ended over a year ago
 *   const arrived = resolveArrivalInstant('2026-12-01T15:04:31Z');                           // mailbox arrival
 *   const sent = resolveArrivalInstant('2026-12-01T10:04', { timeZone, allowLocal: true });  // forwarded block, no zone
 *
 * Instants are whole seconds. A bare offset is refused: only a zone name says which day an
 * email arrived on across a daylight-saving change.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
// The journal takes no entry dated more than 365 days back, so neither does an import.
export const MAX_AGE_MS = 365 * DAY_MS;
const DEFAULT_MONTHS_BACK = 3;
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANT_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?$/;

export class PeriodError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PeriodError';
  }
}

/** The zone a name resolves to, or null when the runtime does not know it. */
function canonicalZone(timeZone) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** True for a zone an approval may carry: a named IANA zone or UTC, never a bare offset such as +05:00. */
export function isNamedTimeZone(timeZone) {
  return typeof timeZone === 'string' && timeZone.length <= 64 && /^[A-Za-z]/.test(timeZone) && canonicalZone(timeZone) !== null;
}

/**
 * The importer's time zone: the one the VillageMetrics app reported from the parent's device
 * when "Let Claude make changes" was turned on, kept with the approval. UTC is taken when the
 * device reported it. Throws when the approval has none or it is not a zone name: the import
 * never guesses a zone and never takes one from the assistant.
 */
export function resolveApprovalTimeZone(timeZone) {
  if (!isNamedTimeZone(timeZone)) {
    throw new PeriodError('VillageMetrics does not know which time zone you are in, so it cannot place emails on the right day. ' +
      'Check the device\'s time zone, then turn "Let Claude make changes" off and on again in AI Tool Access on the phone, and ask again.');
  }
  return timeZone;
}

function wallClock(instantMs, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(new Date(instantMs)).map(part => [part.type, Number(part.value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, second: parts.second };
}

function wallClockAsUtc(clock) {
  return Date.UTC(clock.year, clock.month - 1, clock.day, clock.hour, clock.minute, clock.second);
}

function offsetMs(instantMs, timeZone) {
  return wallClockAsUtc(wallClock(instantMs, timeZone)) - instantMs;
}

/** Every instant at which the zone's clocks read this wall time: none in a gap, two in an overlap. */
function instantsAtWallClock(clock, timeZone) {
  const naive = wallClockAsUtc(clock);
  const offsets = new Set([offsetMs(naive - DAY_MS, timeZone), offsetMs(naive + DAY_MS, timeZone)]);
  return [...offsets].map(offset => naive - offset)
    .filter(instant => wallClockAsUtc(wallClock(instant, timeZone)) === naive)
    .sort((a, b) => a - b);
}

function parseCalendarDate(value, name) {
  const match = typeof value === 'string' ? value.match(CALENDAR_DATE) : null;
  const date = match && { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  const check = date && new Date(Date.UTC(date.year, date.month - 1, date.day));
  if (!check || check.getUTCFullYear() !== date.year || check.getUTCMonth() !== date.month - 1 || check.getUTCDate() !== date.day) {
    throw new PeriodError(`${name} must be a calendar date written YYYY-MM-DD`);
  }
  return date;
}

function addDays(date, days) {
  const moved = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate() };
}

/** The same day of the month that many months earlier, or that month's last day when it is shorter. */
function monthsBefore(date, months) {
  const first = new Date(Date.UTC(date.year, date.month - 1 - months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return { year: first.getUTCFullYear(), month: first.getUTCMonth() + 1, day: Math.min(date.day, lastDay) };
}

/** The first instant of a calendar day in the zone: local midnight, or the first time after a skipped midnight. */
function startOfLocalDay(date, timeZone) {
  const midnight = { ...date, hour: 0, minute: 0, second: 0 };
  const instants = instantsAtWallClock(midnight, timeZone);
  if (instants.length > 0) return instants[0];
  // Midnight was skipped by a clock change: the day starts at the change itself.
  const naive = wallClockAsUtc(midnight);
  return naive - offsetMs(naive - DAY_MS, timeZone);
}

function localDateOf(instantMs, timeZone) {
  const { year, month, day } = wallClock(instantMs, timeZone);
  return { year, month, day };
}

const pad = (value, width = 2) => String(value).padStart(width, '0');
const gmailDate = date => `${pad(date.year, 4)}/${pad(date.month)}/${pad(date.day)}`;
const isoSeconds = instantMs => `${new Date(instantMs).toISOString().slice(0, 19)}Z`;

/**
 * The receipt bounds of one request.
 *
 * With no period named: local midnight three calendar months back, through the request.
 * `periodStart` and `periodEnd` are the first and last local calendar days of a period the
 * parent named; `periodEnd` alone starts three calendar months before it.
 *
 * @returns {{receivedFrom: string, receivedThrough: string, gmailSearchTerm: string, periodShortened: boolean}
 *   | {refused: 'older_than_a_year'}}
 * @throws {PeriodError} for a period that starts after the request or after its own end
 */
export function computeSearchPeriod({ requestInstant, timeZone, periodStart, periodEnd }) {
  const requestMs = Math.floor(requestInstant.getTime() / 1000) * 1000;
  const today = localDateOf(requestMs, timeZone);
  const end = periodEnd === undefined ? undefined : parseCalendarDate(periodEnd, 'periodEnd');
  const start = periodStart === undefined
    ? monthsBefore(end || today, DEFAULT_MONTHS_BACK)
    : parseCalendarDate(periodStart, 'periodStart');

  let fromMs = startOfLocalDay(start, timeZone);
  // The last whole second of the period's final day, never later than the request.
  const endOfPeriodMs = end ? startOfLocalDay(addDays(end, 1), timeZone) - 1000 : requestMs;
  if (fromMs > requestMs) throw new PeriodError('periodStart is after today, so there is no mail to search yet');
  if (fromMs > endOfPeriodMs) throw new PeriodError('periodStart is after periodEnd');
  const throughMs = Math.min(endOfPeriodMs, requestMs);

  const oldestMs = requestMs - MAX_AGE_MS;
  if (throughMs < oldestMs) return { refused: 'older_than_a_year' };
  const periodShortened = fromMs < oldestMs;
  if (periodShortened) fromMs = oldestMs;

  // Gmail reads a bare date as midnight in a zone it chooses, and every zone's midnight
  // falls within a day of that, so the term is one day wider at the start and two at the end.
  const terms = [`after:${gmailDate(addDays(localDateOf(fromMs, timeZone), -1))}`];
  if (end) terms.push(`before:${gmailDate(addDays(localDateOf(throughMs, timeZone), 2))}`);

  return {
    receivedFrom: isoSeconds(fromMs),
    receivedThrough: isoSeconds(throughMs),
    gmailSearchTerm: terms.join(' '),
    periodShortened
  };
}

/**
 * The instant an email arrived, in whole seconds.
 *
 * A mailbox arrival time must carry `Z` or an offset. A time read from a forwarded header
 * block often has neither; with `allowLocal` it is read in the importer's zone, and a local
 * time that the zone's clocks showed twice, or never, is refused instead of guessed.
 *
 * @returns {Date}
 * @throws {PeriodError} naming what is wrong with the time
 */
export function resolveArrivalInstant(value, { timeZone, allowLocal = false } = {}) {
  if (typeof value !== 'string' || !value.trim()) throw new PeriodError('the arrival time is missing');
  const text = value.trim();
  if (INSTANT_WITH_OFFSET.test(text)) {
    const instant = new Date(text);
    if (Number.isNaN(instant.getTime())) throw new PeriodError('the arrival time is not a valid date and time');
    return new Date(Math.floor(instant.getTime() / 1000) * 1000);
  }
  const local = text.match(LOCAL_TIME);
  if (!local) throw new PeriodError('the arrival time must be ISO 8601, such as 2026-12-01T15:04:31Z');
  if (!allowLocal) throw new PeriodError('the arrival time must end in Z or a UTC offset');
  const clock = {
    year: Number(local[1]), month: Number(local[2]), day: Number(local[3]),
    hour: Number(local[4]), minute: Number(local[5]), second: Number(local[6] || 0)
  };
  const naive = new Date(wallClockAsUtc(clock));
  if (naive.getUTCMonth() !== clock.month - 1 || naive.getUTCDate() !== clock.day || naive.getUTCHours() !== clock.hour ||
      naive.getUTCMinutes() !== clock.minute || naive.getUTCSeconds() !== clock.second) {
    throw new PeriodError('the arrival time is not a valid date and time');
  }
  const instants = instantsAtWallClock(clock, timeZone);
  if (instants.length === 0) throw new PeriodError('the forwarded time does not exist in your time zone (the clocks skipped it)');
  if (instants.length > 1) throw new PeriodError('the forwarded time happened twice in your time zone (the clocks went back), so it cannot be placed');
  return new Date(instants[0]);
}
