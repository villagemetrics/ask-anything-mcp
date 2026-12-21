import { expect } from 'chai';
import { transformJournalSearchResults } from '../../src/transformers/journalData.js';
import { SearchJournalsTool } from '../../src/tools/journal/searchJournals.js';
import { SessionManager } from '../../src/session/sessionManager.js';

describe('Journal Search Tool', function() {
  it('asks the API for the page the caller names', async function() {
    const sessions = new SessionManager();
    const sessionId = sessions.createSession('synthetic-user');
    sessions.setSelectedChild(sessionId, 'synthetic-child', 'Synthetic');
    const tool = new SearchJournalsTool(sessions, { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token' });
    const sent = [];
    tool.apiClient.client.defaults.adapter = async config => {
      sent.push({ url: config.url, body: JSON.parse(config.data) });
      return { status: 200, statusText: 'OK', headers: {}, config, data: { results: [], pagination: { total: 7 } } };
    };

    const answer = await tool.execute({ query: 'visual timer', limit: 5, offset: 5 }, sessions.getSession(sessionId));

    expect(sent).to.deep.equal([{ url: '/v1/children/synthetic-child/journal/search', body: { q: 'visual timer', limit: 5, offset: 5 } }]);
    expect(JSON.stringify(answer)).to.include('7');
  });

  
  // Unit tests for transformer
  describe('Journal Search Results Transformer', function() {
    it('should include daysAgo field in transformed results', function() {
      const today = new Date();
      const threeDaysAgo = new Date(today.getTime() - (3 * 24 * 60 * 60 * 1000));
      const mockApiResponse = {
        results: [
          {
            document: {
              journalEntryId: 'test-entry-1',
              date: threeDaysAgo.toISOString().split('T')[0], // YYYY-MM-DD format
              userName: 'Test User',
              results: {
                shortTitle: 'Test Entry Title'
              }
            },
            searchMetadata: {
              rawSnippet: 'Test matching content',
              searchScore: 0.85
            }
          },
          {
            document: {
              journalEntryId: 'test-entry-2', 
              date: today.toISOString().split('T')[0], // Today
              userName: 'Test User',
              results: {
                shortTitle: 'Another Test Entry'
              }
            },
            searchMetadata: {
              rawSnippet: 'More test content',
              searchScore: 0.75
            }
          }
        ],
        pagination: { total: 2 }
      };

      const result = transformJournalSearchResults(mockApiResponse, 'Test Child');
      
      expect(result.results).to.have.length(2);
      expect(result.results[0]).to.have.property('daysAgo');
      expect(result.results[0].daysAgo).to.be.oneOf([2, 3]); // Allow for timezone differences
      expect(result.results[1]).to.have.property('daysAgo');
      expect(result.results[1].daysAgo).to.equal(0);
      
      // Verify other expected fields are still present
      expect(result.results[0]).to.have.property('journalEntryId');
      expect(result.results[0]).to.have.property('date');
      expect(result.results[0]).to.have.property('authorName');
      expect(result.results[0]).to.have.property('summary');
      expect(result.results[0]).to.have.property('matchingChunk');
      expect(result.results[0]).to.have.property('relevanceScore');
    });

    it('should handle null daysAgo for invalid dates', function() {
      const mockApiResponse = {
        results: [{
          document: {
            journalEntryId: 'test-entry',
            date: null, // Invalid date
            userName: 'Test User',
            results: { shortTitle: 'Test Entry' }
          },
          searchMetadata: {
            rawSnippet: 'Test content',
            searchScore: 0.75
          }
        }],
        pagination: { total: 1 }
      };

      const result = transformJournalSearchResults(mockApiResponse, 'Test Child');
      
      expect(result.results[0].daysAgo).to.be.null;
    });

    it('should include all scoring fields when scores are high', function() {
      const mockApiResponse = {
        results: [{
          document: {
            journalEntryId: 'test-entry-high-scores',
            date: '2025-04-07',
            userName: 'Test User',
            results: {
              shortTitle: 'High scoring entry',
              detailScore: 0.85,
              keyMomentScore: 0.78,
              crisisIntensityScore: 0.82,
              effectiveStrategiesScore: 0.89
            }
          },
          searchMetadata: {
            rawSnippet: 'Test content with high scores',
            searchScore: 0.95
          }
        }],
        pagination: { total: 1 }
      };

      const result = transformJournalSearchResults(mockApiResponse, 'Test Child');
      const entry = result.results[0];
      
      expect(entry.detailLevel).to.equal('High detail (0.85/1.0)');
      expect(entry.momentSignificance).to.equal('Major key moment (0.78/1.0)');
      expect(entry.crisisLevel).to.equal('Crisis situation (0.82/1.0)');
      expect(entry.effectiveStrategies).to.equal('Highly effective strategies (0.89/1.0)');
    });

    it('should only include detailLevel when conditional scores are below threshold', function() {
      const mockApiResponse = {
        results: [{
          document: {
            journalEntryId: 'test-entry-low-scores',
            date: '2025-04-07',
            userName: 'Test User',
            results: {
              shortTitle: 'Low scoring entry',
              detailScore: 0.45,
              keyMomentScore: 0.35,
              crisisIntensityScore: 0.25,
              effectiveStrategiesScore: 0.40
            }
          },
          searchMetadata: {
            rawSnippet: 'Test content with low scores',
            searchScore: 0.65
          }
        }],
        pagination: { total: 1 }
      };

      const result = transformJournalSearchResults(mockApiResponse, 'Test Child');
      const entry = result.results[0];
      
      expect(entry.detailLevel).to.equal('Moderate detail (0.45/1.0)');
      expect(entry.momentSignificance).to.be.undefined;
      expect(entry.crisisLevel).to.be.undefined;
      expect(entry.effectiveStrategies).to.be.undefined;
    });

    it('should handle mixed scoring thresholds correctly', function() {
      const mockApiResponse = {
        results: [{
          document: {
            journalEntryId: 'test-entry-mixed-scores',
            date: '2025-04-07',
            userName: 'Test User',
            results: {
              shortTitle: 'Mixed scoring entry',
              detailScore: 0.68,
              keyMomentScore: 0.65, // Above threshold
              crisisIntensityScore: 0.45, // Below threshold
              effectiveStrategiesScore: 0.75 // Above threshold
            }
          },
          searchMetadata: {
            rawSnippet: 'Test content with mixed scores',
            searchScore: 0.75
          }
        }],
        pagination: { total: 1 }
      };

      const result = transformJournalSearchResults(mockApiResponse, 'Test Child');
      const entry = result.results[0];
      
      expect(entry.detailLevel).to.equal('Moderate detail (0.68/1.0)');
      expect(entry.momentSignificance).to.equal('Notable key moment (0.65/1.0)');
      expect(entry.crisisLevel).to.be.undefined; // Below 0.55 threshold
      expect(entry.effectiveStrategies).to.equal('Highly effective strategies (0.75/1.0)');
    });

    it('should handle missing or null score fields gracefully', function() {
      const mockApiResponse = {
        results: [{
          document: {
            journalEntryId: 'test-entry-missing-scores',
            date: '2025-04-07',
            userName: 'Test User',
            results: {
              shortTitle: 'Entry with missing scores',
              detailScore: null,
              // Other scores missing entirely
            }
          },
          searchMetadata: {
            rawSnippet: 'Test content with missing scores',
            searchScore: 0.65
          }
        }],
        pagination: { total: 1 }
      };

      const result = transformJournalSearchResults(mockApiResponse, 'Test Child');
      const entry = result.results[0];
      
      expect(entry.detailLevel).to.be.undefined;
      expect(entry.momentSignificance).to.be.undefined;
      expect(entry.crisisLevel).to.be.undefined;
      expect(entry.effectiveStrategies).to.be.undefined;
    });
  });
});
