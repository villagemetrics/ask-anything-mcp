import { isNamedTimeZone } from '../../emailImport/searchPeriod.js';
import { requireWholeNumber } from '../../utils/answerPage.js';
import { MAX_ANSWER_CHARACTERS, fillPage } from '../answerPage.js';
import { requireShortRange, weekdayOf } from '../calendar.js';
import { loadReportTexts } from '../reportTexts.js';
import { readVillage } from '../village.js';

const FEED_PAGE = 50; // Max allowed by the feed API
const CUT_MARK = ' [Cut here. The rest of this entry is too long to send.]';

/** A moment as the app shows it where the parent is: "2026-12-05T07:10". */
function shownAtIn(timeZone, epoch) {
  if (!timeZone) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  }).formatToParts(new Date(epoch * 1000)).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** The family's own words in every journal entry filed on a range of dates, newest first. */
export class ReadJournalEntriesTool {
  constructor(context) {
    this.context = context;
  }

  static get definition() {
    return {
      name: 'read_journal_entries',
      description: loadReportTexts().descriptionFor('read_journal_entries'),
      inputSchema: {
        type: 'object',
        properties: {
          startDate: { type: 'string', description: 'First day, YYYY-MM-DD. Use with endDate to start a read.' },
          endDate: { type: 'string', description: 'Last day, included, YYYY-MM-DD. At most 400 days.' },
          cursor: { type: 'string', description: 'To continue, send nextPage from the previous answer unchanged as the entire tool input.' },
          offset: { type: 'integer', minimum: 0, description: 'Older callers can supply a numeric starting position with the dates. Prefer nextPage.' }
        }
      }
    };
  }

  async execute(input, session) {
    const { startDate, endDate, offset = 0 } = journalPage(input);
    requireShortRange(startDate, endDate);
    requireWholeNumber('offset', offset, 0, Number.MAX_SAFE_INTEGER);
    const { apiClient, sessionManager, timeZone } = this.context;
    const { childId, childName } = sessionManager.getSelectedChild(session.sessionId);
    const zone = isNamedTimeZone(timeZone) ? timeZone : null;

    const [village, first] = await Promise.all([readVillage(apiClient, childId), this.readFeed(childId, { startDate, endDate, offset })]);
    const cards = [...first.cards];
    let { nextOffset } = first;
    // Short entries: one page of the feed can be less than one answer holds.
    while (nextOffset !== null && JSON.stringify(cards.map(card => describe(card, village, zone))).length < MAX_ANSWER_CHARACTERS) {
      const page = await this.readFeed(childId, { startDate, endDate, offset: nextOffset });
      cards.push(...page.cards);
      ({ nextOffset } = page);
    }

    const answerWith = entries => {
      const next = offset + entries.length;
      const nextOffset = next < first.total ? next : null;
      const nextPage = nextOffset === null ? null : {
        cursor: Buffer.from(`${startDate}/${endDate}/${nextOffset}`).toString('base64url')
      };
      return { childName, startDate, endDate, total: first.total, shown: entries.length, nextPage, nextOffset, entries };
    };
    const entries = cards.map(card => describe(card, village, zone));
    const { answer, taken } = fillPage(entries, answerWith);
    return taken || !entries.length ? answer : JSON.stringify(answerWith([cutToFit(entries[0], answerWith)]));
  }

  async readFeed(childId, dates) {
    const { results, nextOffset, total } = await this.context.apiClient.listJournalEntries(childId, { ...dates, limit: FEED_PAGE });
    // An API from before the feed took dates answers with every entry and no total.
    if (!Number.isInteger(total) || nextOffset === undefined) throw new Error('The journal entries for those dates could not be read. Try again.');
    return { cards: results, nextOffset, total };
  }
}

function journalPage(input) {
  const { cursor, startDate, endDate, offset } = input;
  if (cursor === undefined) return input;
  const error = 'To continue reading, send nextPage from the previous answer unchanged.';
  if (startDate !== undefined || endDate !== undefined || offset !== undefined
    || typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(cursor)) throw new Error(error);
  const decoded = Buffer.from(cursor, 'base64url').toString();
  const match = /^(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})\/([1-9]\d*)$/.exec(decoded);
  if (!match || Buffer.from(decoded).toString('base64url') !== cursor) throw new Error(error);
  return { startDate: match[1], endDate: match[2], offset: Number(match[3]) };
}

function describe(card, village, timeZone) {
  if (!card.entryDate) throw new Error('A journal entry on those dates could not be read. Try again.');
  if (typeof card.text !== 'string') throw new Error(`The journal entry of ${card.entryDate} could not be read. Try again, or ask for the dates around it and tell the parent that day is left out.`);
  return {
    journalEntryId: card.journalEntryId,
    date: card.entryDate,
    weekday: weekdayOf(card.entryDate),
    shownAt: shownAtIn(timeZone, card.epoch),
    author: card.userName,
    authorRole: village.get(card.userId)?.role ?? null,
    words: card.text,
    hashtags: (card.hashtags || []).map(({ hashtag }) => hashtag)
  };
}

/** An entry too long for an answer of its own, with as many of its words as fit and a mark where they stop. */
function cutToFit(entry, answerWith) {
  let kept = entry.words.length;
  const cut = () => ({ ...entry, words: entry.words.slice(0, kept) + CUT_MARK });
  for (let size; (size = JSON.stringify(answerWith([cut()])).length) >= MAX_ANSWER_CHARACTERS;) {
    kept = Math.min(kept - 1, Math.floor(kept * MAX_ANSWER_CHARACTERS / size));
  }
  return cut();
}
