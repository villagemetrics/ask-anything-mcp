import { createLogger } from '../../utils/logger.js';
import { VMApiClient } from '../../clients/vmApiClient.js';
import { transformJournalAnalysis } from '../../transformers/analysisData.js';
import { requireWholeNumber } from '../../utils/answerPage.js';

const logger = createLogger('ListNotableJournalEntriesTool');

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 40; // Keeps the answer small enough for the assistant to accept

export class ListNotableJournalEntriesTool {
  constructor(sessionManager, apiOptions = {}) {
    this.sessionManager = sessionManager;
    this.apiClient = new VMApiClient(apiOptions);
  }

  static get definition() {
    return {
      name: 'list_notable_journal_entries',
      description: `List journal entries that stand out as particularly noteworthy based on algorithmic scoring. Returns a curated list of entries that scored highly (0.7+) in special categories like key moments, heartfelt stories, funny moments, effective strategies, turnarounds, and more. Also provides journal statistics for the time period. Newest first: totalNotableEntries says how many qualified, and when hasMore is true, ask again with offset set to nextOffset for the rest.

Best for answering:
- "What were the most important moments recently?"
- "Show me heartfelt or touching stories"
- "What funny things happened lately?" 
- "List entries showing effective strategies working"
- "What key breakthroughs or turnarounds occurred?"
- "Show me the most significant events in this period"
- "What notable successes should we celebrate?"
- "List entries that stand out from the routine"`,
      inputSchema: {
        type: 'object',
        properties: {
          timeRange: {
            type: 'string',
            description: 'Analysis time period',
            enum: ['last_7_days', 'last_30_days', 'last_90_days', 'last_180_days', 'last_365_days']
          },
          limit: {
            type: 'integer',
            description: `How many entries to return (default: ${DEFAULT_LIMIT})`,
            minimum: 1,
            maximum: MAX_LIMIT
          },
          offset: {
            type: 'integer',
            description: 'How many of the newest entries to skip (default: 0). Use nextOffset from the answer before.',
            minimum: 0
          }
        },
        required: ['timeRange']
      }
    };
  }

  async execute(args, session) {
    const { timeRange, limit = DEFAULT_LIMIT, offset = 0 } = args;
    
    if (!timeRange) {
      throw new Error('Time range is required');
    }

    const validTimeRanges = ['last_7_days', 'last_30_days', 'last_90_days', 'last_180_days', 'last_365_days'];
    if (!validTimeRanges.includes(timeRange)) {
      throw new Error(`Invalid time range. Must be one of: ${validTimeRanges.join(', ')}`);
    }

    requireWholeNumber('limit', limit, 1, MAX_LIMIT);
    requireWholeNumber('offset', offset, 0);

    // Ensure child is selected (stateful - childId comes from session)
    const { childId, childName } = this.sessionManager.getSelectedChild(session.sessionId);
    
    try {
      // Get journal analysis data from API
      const rawData = await this.apiClient.getAnalysisData(childId, timeRange, 'journal');
      
      // Transform to LLM-friendly format (extracts only journal-related data)
      const transformed = transformJournalAnalysis(rawData, childName, timeRange, { limit, offset });
      
      logger.debug('Notable journal entries retrieved', { 
        childId, 
        timeRange, 
        hasData: transformed.hasData,
        keyMomentCount: rawData?.keyMoments?.length || 0,
        compressionRatio: transformed.compressionInfo?.compressionRatio
      });
      
      return transformed;
    } catch (error) {
      if (error.response?.status === 403) {
        return {
          timeRange,
          childName,
          message: `Access denied: You don't have permission to view journal entries for ${childName}. This requires journal viewing permissions. Contact a parent or guardian to request access.`,
          hasData: false,
          permissionError: true
        };
      }
      
      if (error.response?.status === 404) {
        return {
          timeRange,
          childName,
          message: `No notable journal entries found for ${childName} in the ${timeRange} period. Journal entries may not exist yet or none may have scored highly in special categories.`,
          hasData: false
        };
      }
      
      logger.error('Failed to find notable journal entries', { error: error.message, timeRange });
      throw new Error(`Failed to find notable journal entries: ${error.message}`);
    }
  }
}