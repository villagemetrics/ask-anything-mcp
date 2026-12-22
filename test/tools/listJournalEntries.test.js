import { expect } from 'chai';
import { SessionManager } from '../../src/session/sessionManager.js';
import { ListJournalEntriesTool } from '../../src/tools/journal/listJournalEntries.js';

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
});
