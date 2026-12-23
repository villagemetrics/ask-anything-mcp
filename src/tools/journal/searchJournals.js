import { createLogger } from '../../utils/logger.js';
import { VMApiClient } from '../../clients/vmApiClient.js';
import { transformJournalSearchResults } from '../../transformers/journalData.js';

const logger = createLogger('SearchJournalsTool');

export class SearchJournalsTool {
  constructor(sessionManager, apiOptions = {}) {
    this.sessionManager = sessionManager;
    // The hosted tools give the approval's time zone (null when it has none), so daysAgo is
    // counted from the parent's own date. The library gives nothing and keeps its own clock.
    this.readerTimeZone = apiOptions.readerTimeZone;
    this.apiClient = new VMApiClient(apiOptions);
  }

  static get definition() {
    return {
      name: 'search_journal_entries',
      description: 'Search journal entries using semantic (meaning-based) search powered by AI. Finds content related to the overall meaning of your query, not just exact keyword matches. Works best with natural language descriptions of what you\'re looking for. Results include scoring to help you decide which entries warrant full retrieval with get_journal_entry. Each entry is one result, shown with its best-matching passage. totalResults counts only the entries among the closest matches the search looked at, so never give it as how often something happened.',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Natural language search query describing what you\'re looking for. The search uses semantic understanding to find relevant content based on meaning, not just exact word matches. Examples: "tantrum at bedtime", "successful strategies for transitions", "funny moments with siblings". Avoid keyword stuffing (lists of similar terms) - the search engine captures meaning and context automatically. Use descriptive phrases that express your search intent clearly. Note: Multiple concepts in one query work like weighted OR (entries matching some concepts will be returned with lower scores than entries matching all concepts). Use separate searches when you want comprehensive coverage of distinct topics or when combining concepts might dilute your results.'
          },
          limit: {
            type: 'number',
            description: 'Maximum number of results to return (default: 10)',
            minimum: 1,
            maximum: 50
          },
          offset: {
            type: 'number',
            description: 'Offset for pagination (default: 0)',
            minimum: 0
          }
        },
        required: ['query']
      }
    };
  }

  async execute(args, session) {
    const { query, limit = 10, offset = 0 } = args;
    
    if (!query) {
      throw new Error('Search query is required');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('INVALID_SEARCH_LIMIT');

    // Ensure child is selected (stateful - childId comes from session)
    const { childId, childName } = this.sessionManager.getSelectedChild(session.sessionId);
    
    try {
      // Call the journal search API endpoint
      const response = await this.apiClient.searchJournals(childId, query, { limit, offset });
      
      logger.debug('Journal search completed', { 
        childId, 
        queryCharCount: query.length,
        resultCount: response.results?.length || 0,
        totalResults: response.pagination?.total || 0
      });
      
      // Transform verbose API response to LLM decision-making format
      const transformed = transformJournalSearchResults(response, session.selectedChildName, { readerTimeZone: this.readerTimeZone });
      
      logger.debug('Journal search transformed', {
        originalSize: JSON.stringify(response).length,
        transformedSize: JSON.stringify(transformed).length,
        reduction: `${Math.round((1 - JSON.stringify(transformed).length / JSON.stringify(response).length) * 100)}%`
      });
      
      return transformed;
      
    } catch (error) {
      logger.error('Failed to search journals', { 
        error: error.message,
        childId,
        queryCharCount: query.length
      });
      if (['CANCELLED', 'DEADLINE_EXCEEDED'].includes(error.code)) throw error;
      throw new Error(`Failed to search journals: ${error.message}`);
    }
  }
}
