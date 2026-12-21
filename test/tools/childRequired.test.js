// Every tool that reads one child's data refuses, before it calls the API, when no child is
// selected. The analysis tools' cases are in analysisTools.test.js.
import { expect } from 'chai';
import { ToolRegistry } from '../../src/tools/registry.js';
import { SessionManager } from '../../src/session/sessionManager.js';

const CALLS = {
  get_behavior_scores: { date: '2026-12-01' },
  get_date_range_metadata: {},
  search_journal_entries: { query: 'test' },
  list_journal_entries: { timeRange: 'last_7_days' },
  get_journal_entry: { journalEntryId: 'journal_entry_1' },
  get_journal_entry_analysis: { journalEntryId: 'journal_entry_1' },
  list_village_members: {}
};

describe('Tools that need a selected child', function () {
  const sessions = new SessionManager();
  const registry = new ToolRegistry(sessions, { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token' });

  for (const [name, args] of Object.entries(CALLS)) {
    it(`${name} refuses with none selected`, async function () {
      let refusal;
      await registry.executeTool(name, args, sessions.createSession('test-user')).catch(error => { refusal = error; });
      expect(refusal?.message).to.include('No child selected');
    });
  }
});
