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

  it('offers only a query and offset pages, and refuses more than 50 results', async function() {
    expect(Object.keys(SearchJournalsTool.definition.inputSchema.properties)).to.deep.equal(['query', 'limit', 'offset']);
    const sessions = new SessionManager();
    const sessionId = sessions.createSession('synthetic-user');
    sessions.setSelectedChild(sessionId, 'synthetic-child', 'Synthetic');
    const tool = new SearchJournalsTool(sessions, { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token' });
    tool.apiClient.client.defaults.adapter = async () => { throw new Error('must not be sent'); };
    const refused = await tool.execute({ query: 'visual timer', limit: 51 }, sessions.getSession(sessionId)).catch(error => error);
    expect(refused.message).to.include('INVALID_SEARCH_LIMIT');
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

    // AC-TOOLS-01: the hosted function's clock is UTC, so a day is counted from the parent's own date.
    it('counts daysAgo from today\'s date in the reader\'s time zone, and leaves it out when the zone is not known', function() {
      const entries = dates => ({ results: dates.map((date, index) => ({ document: { journalEntryId: `entry-${index}`, date } })) });
      const daysAgo = (dates, options) => transformJournalSearchResults(entries(dates), 'Test Child', options).results.map(result => result.daysAgo);
      // 8:30 in the evening of December 20 in New York is already December 21 in UTC.
      const evening = new Date('2026-12-21T01:30:00Z');
      const dates = ['2026-12-20', '2026-12-19', '2026-12-13T09:00:00Z', '2026-12-21'];
      expect(daysAgo(dates, { readerTimeZone: 'America/New_York', now: evening })).to.deep.equal([0, 1, 7, 0]);
      expect(daysAgo(dates, { readerTimeZone: 'UTC', now: evening })).to.deep.equal([1, 2, 8, 0]);
      // East of UTC the parent's date is ahead in their morning: 8:00 on December 21 in Auckland.
      expect(daysAgo(dates, { readerTimeZone: 'Pacific/Auckland', now: new Date('2026-12-20T19:00:00Z') })).to.deep.equal([1, 2, 8, 0]);
      // Across the day daylight saving ends in New York (November 1, 2026), a day is still a calendar day.
      expect(daysAgo(['2026-10-31', '2026-11-01'], { readerTimeZone: 'America/New_York', now: new Date('2026-11-02T04:30:00Z') })).to.deep.equal([1, 0]);
      // No zone with the approval, or one the runtime does not know: no count, never a guess.
      expect(daysAgo(dates, { readerTimeZone: null, now: evening })).to.deep.equal([null, null, null, null]);
      expect(daysAgo(dates, { readerTimeZone: 'Mars/Olympus', now: evening })).to.deep.equal([null, null, null, null]);
    });

    it('gives the tool\'s answer the count for the zone its host supplies', async function() {
      const answerWith = async apiOptions => {
        const sessions = new SessionManager();
        const sessionId = sessions.createSession('synthetic-user');
        sessions.setSelectedChild(sessionId, 'synthetic-child', 'Synthetic');
        const tool = new SearchJournalsTool(sessions, { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token', ...apiOptions });
        // An entry dated today in Kiritimati (UTC+14), which is tomorrow in Honolulu and, for ten hours of the day, in UTC.
        const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati' }).format(new Date());
        tool.apiClient.client.defaults.adapter = async config => ({
          status: 200, statusText: 'OK', headers: {}, config, data: { results: [{ document: { journalEntryId: 'entry-1', date: '2020-01-01' } }, { document: { journalEntryId: 'entry-2', date } }] }
        });
        return (await tool.execute({ query: 'visual timer' }, sessions.getSession(sessionId))).results.map(result => result.daysAgo);
      };
      const [longAgo, today] = await answerWith({ readerTimeZone: 'Pacific/Kiritimati' });
      expect(today).to.equal(0);
      expect(longAgo).to.be.greaterThan(2000);
      expect(await answerWith({ readerTimeZone: null })).to.deep.equal([null, null]);
      // The library gives no zone and keeps counting from its own machine's midnight.
      expect((await answerWith({}))[0]).to.be.a('number');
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
