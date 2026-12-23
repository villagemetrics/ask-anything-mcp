import { createLogger } from '../../utils/logger.js';
import { VMApiClient } from '../../clients/vmApiClient.js';
import { calculateDaysAgo, calendarDateIn } from '../../transformers/journalData.js';
import { requireWholeNumber, takePage } from '../../utils/answerPage.js';

const logger = createLogger('ListJournalEntriesTool');

const DAYS_IN_RANGE = { last_7_days: 7, last_14_days: 14, last_30_days: 30, last_60_days: 60 };
const MAX_LIMIT = 40;
const FEED_PAGE = 50; // Max allowed by the feed API
const DAY_MS = 24 * 60 * 60 * 1000;
// The feed is ordered by a UTC moment. It can fall before the entry's date by the two days a caregiver
// can mark an entry back in the app, and up to one more for the time zone.
const FEED_ORDER_MARGIN_DAYS = 3;

const asDate = ms => new Date(ms).toISOString().slice(0, 10);

export class ListJournalEntriesTool {
  constructor(sessionManager, apiOptions = {}) {
    this.sessionManager = sessionManager;
    // As in SearchJournalsTool: the approval's zone from the hosted tools, null when it has none
    this.readerTimeZone = apiOptions.readerTimeZone;
    this.apiClient = new VMApiClient(apiOptions);
  }

  static get definition() {
    return {
      name: 'list_journal_entries',
      description: 'List the journal entries dated within a time range, newest first. totalResults says how many the range holds, and when hasMore is true, ask again with offset set to nextOffset for the rest. Returns summary information to help decide which entries need full retrieval with get_journal_entry.',
      inputSchema: {
        type: 'object',
        properties: {
          timeRange: {
            type: 'string',
            enum: Object.keys(DAYS_IN_RANGE),
            default: 'last_30_days',
            description: 'Time period to retrieve entries from, ending today'
          },
          limit: {
            type: 'integer',
            description: `How many entries to return (default: ${MAX_LIMIT})`,
            minimum: 1,
            maximum: MAX_LIMIT
          },
          offset: {
            type: 'integer',
            description: 'How many of the newest entries to skip (default: 0). Use nextOffset from the answer before.',
            minimum: 0
          }
        }
      }
    };
  }

  /**
   * Every journal entry dated on or after a day, newest first. The feed takes no dates, so its pages
   * are read until they are past that day.
   * @private
   */
  async _entriesSince(childId, startDate) {
    const readUntilEpoch = Date.parse(startDate) / 1000 - FEED_ORDER_MARGIN_DAYS * DAY_MS / 1000;
    const entries = new Map(); // By ID: an entry added while pages are read moves others onto the next page
    let offset = 0;
    while (offset !== null) {
      const page = await this.apiClient.listJournalEntries(childId, { limit: FEED_PAGE, offset });
      for (const entry of page.results) {
        if (!entry.entryDate) throw new Error('The journal list gave an entry without its date');
        if (entry.entryDate >= startDate) entries.set(entry.journalEntryId, entry);
      }
      offset = page.oldestEpoch < readUntilEpoch ? null : page.nextOffset ?? null;
    }
    // A stable sort, so entries of one day keep the feed's order
    return [...entries.values()].sort((a, b) => (a.entryDate < b.entryDate ? 1 : a.entryDate > b.entryDate ? -1 : 0));
  }

  /**
   * Format score as label with value for display
   * @private
   */
  _formatScoreLabel(label, score) {
    return `${label} (${score.toFixed(2)}/1.0)`;
  }

  /**
   * Get detail level label and formatted string based on score
   * @private
   */
  _getDetailLevel(detailScore) {
    if (typeof detailScore !== 'number' || detailScore < 0 || detailScore > 1) {
      return null;
    }
    
    let label;
    if (detailScore >= 0.75) {
      label = 'High detail';
    } else if (detailScore >= 0.45) {
      label = 'Moderate detail';
    } else {
      label = 'Brief detail';
    }
    
    return this._formatScoreLabel(label, detailScore);
  }

  /**
   * Get moment significance label and formatted string based on score
   * Only returns a value if score >= 0.55
   * @private
   */
  _getMomentSignificance(keyMomentScore) {
    if (typeof keyMomentScore !== 'number' || keyMomentScore < 0.55) {
      return null;
    }
    
    let label;
    if (keyMomentScore >= 0.75) {
      label = 'Major key moment';
    } else if (keyMomentScore >= 0.65) {
      label = 'Notable key moment';
    } else {
      label = 'Minor key moment';
    }
    
    return this._formatScoreLabel(label, keyMomentScore);
  }

  /**
   * Get crisis level label and formatted string based on score
   * Only returns a value if score >= 0.55
   * @private
   */
  _getCrisisLevel(crisisIntensityScore) {
    if (typeof crisisIntensityScore !== 'number' || crisisIntensityScore < 0.55) {
      return null;
    }
    
    let label;
    if (crisisIntensityScore >= 0.75) {
      label = 'Crisis situation';
    } else if (crisisIntensityScore >= 0.65) {
      label = 'High intensity';
    } else {
      label = 'Elevated situation';
    }
    
    return this._formatScoreLabel(label, crisisIntensityScore);
  }

  /**
   * Get effective strategies label and formatted string based on score
   * Only returns a value if score >= 0.55
   * @private
   */
  _getEffectiveStrategies(effectiveStrategiesScore) {
    if (typeof effectiveStrategiesScore !== 'number' || effectiveStrategiesScore < 0.55) {
      return null;
    }
    
    let label;
    if (effectiveStrategiesScore >= 0.75) {
      label = 'Highly effective strategies';
    } else if (effectiveStrategiesScore >= 0.65) {
      label = 'Good strategies';
    } else {
      label = 'Helpful strategies';
    }
    
    return this._formatScoreLabel(label, effectiveStrategiesScore);
  }

  /**
   * Transform feed entries to list format
   * @private
   */
  _describeEntries(entries) {
    return entries.map(item => {
      const result = {
        journalEntryId: item.journalEntryId,
        date: item.entryDate,
        daysAgo: calculateDaysAgo(item.entryDate, { timeZone: this.readerTimeZone }),
        authorName: item.userName || 'Unknown',
        summary: item.shortTitle || 'No summary available',
        excerpt: item.summary || 'No excerpt available'
      };

      // Add scoring fields like search results
      // Always include detail level
      const detailLevel = this._getDetailLevel(item.detailScore);
      if (detailLevel) {
        result.detailLevel = detailLevel;
      }
      
      // Conditionally include moment significance (≥0.55 threshold)
      const momentSignificance = this._getMomentSignificance(item.keyMomentScore);
      if (momentSignificance) {
        result.momentSignificance = momentSignificance;
      }
      
      // Conditionally include crisis level (≥0.55 threshold)
      const crisisLevel = this._getCrisisLevel(item.crisisIntensityScore);
      if (crisisLevel) {
        result.crisisLevel = crisisLevel;
      }
      
      // Conditionally include effective strategies (≥0.55 threshold)
      const effectiveStrategies = this._getEffectiveStrategies(item.effectiveStrategiesScore);
      if (effectiveStrategies) {
        result.effectiveStrategies = effectiveStrategies;
      }

      return result;
    });
  }

  async execute(args, session) {
    const { timeRange = 'last_30_days', limit = MAX_LIMIT, offset = 0 } = args;
    if (!Object.hasOwn(DAYS_IN_RANGE, timeRange)) {
      throw new Error(`Invalid time range. Must be one of: ${Object.keys(DAYS_IN_RANGE).join(', ')}`);
    }
    requireWholeNumber('limit', limit, 1, MAX_LIMIT);
    requireWholeNumber('offset', offset, 0);
    
    // Ensure child is selected (stateful - childId comes from session)
    const { childId, childName } = this.sessionManager.getSelectedChild(session.sessionId);
    
    try {
      const endDate = calendarDateIn(this.readerTimeZone, new Date()) ?? asDate(Date.now());
      const startDate = asDate(Date.parse(endDate) - (DAYS_IN_RANGE[timeRange] - 1) * DAY_MS);
      const inRange = await this._entriesSince(childId, startDate);
      const { items, paging } = takePage(inRange, { limit, offset });
      
      logger.debug('Journal entries listed', { childId, timeRange, totalResults: inRange.length, ...paging });
      
      return {
        childName,
        timeRange,
        dateRange: { startDate, endDate },
        totalResults: inRange.length,
        ...paging,
        results: this._describeEntries(items),
        message: `${inRange.length} journal entries are dated in this range, and this answer gives ${items.length} of them. Use journal entry IDs for full details.`
      };
      
    } catch (error) {
      logger.error('Failed to list journal entries', { 
        error: error.message,
        childId,
        timeRange
      });
      throw new Error(`Failed to list journal entries: ${error.message}`);
    }
  }
}