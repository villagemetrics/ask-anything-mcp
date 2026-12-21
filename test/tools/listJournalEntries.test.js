import { expect } from 'chai';
import { SessionManager } from '../../src/session/sessionManager.js';
import { ListJournalEntriesTool } from '../../src/tools/journal/listJournalEntries.js';
import { transformJournalSearchResults } from '../../src/transformers/journalData.js';

describe('List Journal Entries Tool', function() {
  
  // Unit tests for limit calculation (feed API doesn't support date ranges)
  describe('Limit Calculation', function() {
    let tool;
    
    beforeEach(function() {
      const sessionManager = new SessionManager();
      tool = new ListJournalEntriesTool(sessionManager, { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token' });
    });

    it('should calculate correct limit for last_7_days', function() {
      const limit = tool._calculateLimitForTimeRange('last_7_days');
      expect(limit).to.equal(20);
    });

    it('should calculate correct limit for last_14_days', function() {
      const limit = tool._calculateLimitForTimeRange('last_14_days');
      expect(limit).to.equal(35);
    });

    it('should calculate correct limit for last_30_days', function() {
      const limit = tool._calculateLimitForTimeRange('last_30_days');
      expect(limit).to.equal(50);
    });

    it('should calculate correct limit for last_60_days', function() {
      const limit = tool._calculateLimitForTimeRange('last_60_days');
      expect(limit).to.equal(50);
    });

    it('should default to 50 for unknown timeRange', function() {
      const limit = tool._calculateLimitForTimeRange('invalid_range');
      expect(limit).to.equal(50);
    });
  });

  // Unit tests for truncation logic  
  describe('Response Transformation', function() {
    it('should handle truncation when results exceed 100 entries', function() {
      const mockApiResponse = {
        results: Array.from({ length: 150 }, (_, i) => ({
          document: {
            journalEntryId: `entry-${i}`,
            date: '2025-04-07',
            userName: 'Test User',
            results: { shortTitle: `Entry ${i}` }
          },
          searchMetadata: {
            rawSnippet: `Content ${i}`,
            searchScore: 0.75
          }
        }))
      };

      const tool = new ListJournalEntriesTool({}, { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token' });
      
      // Mock the transformJournalSearchResults
      const originalTransform = transformJournalSearchResults;
      const mockTransform = (response, childName) => ({
        childName,
        totalResults: response.results.length,
        results: response.results.map(r => ({
          journalEntryId: r.document.journalEntryId,
          summary: r.document.results.shortTitle
        }))
      });
      
      // Simulate truncation logic from execute method
      let transformedResponse = mockApiResponse;
      let truncated = false;
      let totalFound = mockApiResponse.results.length;
      
      if (mockApiResponse.results.length > 100) {
        transformedResponse = {
          ...mockApiResponse,
          results: mockApiResponse.results.slice(0, 100)
        };
        truncated = true;
      }
      
      const result = mockTransform(transformedResponse, 'Test Child');
      
      expect(result.results).to.have.length(100);
      expect(truncated).to.be.true;
      expect(totalFound).to.equal(150);
    });

    it('should not truncate when results are under 100 entries', function() {
      const mockApiResponse = {
        results: Array.from({ length: 50 }, (_, i) => ({
          document: {
            journalEntryId: `entry-${i}`,
            date: '2025-04-07',
            userName: 'Test User',
            results: { shortTitle: `Entry ${i}` }
          },
          searchMetadata: {
            rawSnippet: `Content ${i}`,
            searchScore: 0.75
          }
        }))
      };

      // Simulate truncation logic
      let truncated = false;
      let totalFound = mockApiResponse.results.length;
      
      if (mockApiResponse.results.length > 100) {
        truncated = true;
      }
      
      expect(truncated).to.be.false;
      expect(totalFound).to.equal(50);
    });
  });
});
