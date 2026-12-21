// Exploration script — not part of the main program.
//
// Measures how large each read tool's answer is, in the bytes the hosted function would send
// through the load balancer, at the largest inputs each tool accepts. It answers the read half
// of the question "do the tools' answers fit under the 900,000-byte limit?" for a child with a
// lot of data. Read-only: it only runs the read tools (journal search is a read made by POST).
//
//   export VM_API_BASE_URL=https://api-dev.villagemetrics.com VM_AUTH_TOKEN=<a parent's development app sign-in token>
//   node scripts/exploration/measure-read-tool-answer-sizes.mjs               # every child that parent sees
//   node scripts/exploration/measure-read-tool-answer-sizes.mjs "Child Name"  # one child
//
// It prints sizes and counts only, never an answer's text.
import { ToolRegistry } from '../../src/tools/registry.js';
import { SessionManager } from '../../src/session/sessionManager.js';
import { muteToolLogs } from '../../src/utils/logger.js';
import { MAX_MESSAGE_BYTES } from '../../hosted/src/config.js';

if (!process.env.VM_AUTH_TOKEN || !process.env.VM_API_BASE_URL) {
  console.error('Set VM_API_BASE_URL and VM_AUTH_TOKEN (development) first.');
  process.exit(1);
}
muteToolLogs();

const LONGEST = 'last_365_days';
const HASHTAG_TYPES = ['BehaviorConcept', 'Incident', 'Activity', 'Emotion', 'Person', 'Place', 'RootCause', 'Outcome',
  'BehaviorMethod', 'Food', 'Time', 'Object', 'Event', 'Action', 'HealthSymptom', 'EnvironmentalFactor', 'CommunicationMode'];
const HELP_SECTIONS = ['getting-started-setup', 'journal-recording-processing', 'behavior-tracking-goals',
  'village-invitations-management', 'analysis-insights-troubleshooting', 'medication-tracking-analysis',
  'search-ask-anything-features', 'data-export-sharing-permissions', 'account-settings-privacy',
  'hashtag-organization-system', 'ai-tools-integration', 'subscription-billing-access', 'troubleshooting-technical-issues'];

const sessions = new SessionManager();
const sessionId = sessions.createSession('size-measurement', {});
const registry = new ToolRegistry(sessions, { tokenType: 'auth', authToken: process.env.VM_AUTH_TOKEN });

// The hosted function's own arithmetic (hosted/src/toolServer.js): the answer is JSON inside the
// HTTP body, which is a JSON string inside the Lambda response.
const sentSize = text => Buffer.byteLength(JSON.stringify(JSON.stringify({ content: [{ type: 'text', text }] })), 'utf8');

const today = new Date().toISOString().slice(0, 10);
const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
const rows = [];
async function measure(child, tool, args, label = '') {
  try {
    const result = await registry.executeTool(tool, args, sessionId);
    const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
    rows.push({ child, tool, label, bytes: sentSize(text) });
    return result;
  } catch (error) {
    rows.push({ child, tool, label, bytes: 0, failed: error.message.slice(0, 60) });
    return null;
  }
}

const listed = await registry.executeTool('list_children', {}, sessionId);
const children = (listed.children || []).filter(child => !process.argv[2] || child.fullName === process.argv[2] || child.preferredName === process.argv[2]);
if (!children.length) {
  console.error('No matching child.');
  process.exit(1);
}

for (const [index, child] of children.entries()) {
  const name = `child ${index + 1}`;
  await registry.executeTool('select_child', { childName: child.fullName }, sessionId);
  await measure(name, 'list_village_members', { includeInvitationDetails: true });
  await measure(name, 'get_date_range_metadata', {});
  const entries = await measure(name, 'list_journal_entries', { timeRange: 'last_60_days' });
  const query = 'everything that happened at home, at school and in therapy';
  await measure(name, 'search_journal_entries', { query, limit: 50 }, 'conversational, limit 50');
  await measure(name, 'search_journal_entries', { query, limit: 360, mode: 'insight_evidence', startDate: yearAgo, endDate: today }, 'insight_evidence, limit 360');
  for (const tool of ['get_overview_analysis', 'get_behavior_analysis', 'get_medication_analysis', 'list_notable_journal_entries']) {
    await measure(name, tool, { timeRange: LONGEST }, LONGEST);
  }
  for (const hashtagType of HASHTAG_TYPES) await measure(name, 'get_hashtag_analysis', { hashtagType, timeRange: LONGEST }, hashtagType);
  const ids = JSON.stringify(entries || '').match(/journal_entry_[0-9a-f-]{36}/g) || [];
  for (const journalEntryId of [...new Set(ids)].slice(0, 25)) {
    await measure(name, 'get_journal_entry', { journalEntryId }, 'one of 25');
    await measure(name, 'get_journal_entry_analysis', { journalEntryId }, 'one of 25');
  }
}
for (const section of HELP_SECTIONS) await measure('-', 'get_product_help', { section }, section);

const largest = new Map();
for (const row of rows) {
  const key = `${row.child} ${row.tool} ${row.tool === 'search_journal_entries' ? row.label : ''}`;
  if (!largest.has(key) || largest.get(key).bytes < row.bytes) largest.set(key, row);
}
console.log(`Largest answer per tool, in bytes as sent (limit ${MAX_MESSAGE_BYTES.toLocaleString()}):`);
for (const row of [...largest.values()].sort((a, b) => b.bytes - a.bytes)) {
  const share = ((row.bytes / MAX_MESSAGE_BYTES) * 100).toFixed(1);
  console.log(`${String(row.bytes).padStart(9)}  ${share.padStart(5)}%  ${row.child}  ${row.tool}  ${row.label}${row.failed ? `  (failed: ${row.failed})` : ''}`);
}
const failures = rows.filter(row => row.failed).length;
console.log(`${rows.length} answers measured, ${failures} failed, ${rows.filter(row => row.bytes > MAX_MESSAGE_BYTES).length} over the limit.`);
