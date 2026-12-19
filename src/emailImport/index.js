/**
 * Email import for the interactive VillageMetrics MCP server: four tools that let a parent's
 * AI assistant add emails from a school or therapist to their child's journal.
 *
 *   const tools = createEmailImportTools(sessionManager, apiOptions);
 *   // -> [BeginEmailImportTool, CheckEmailImportsTool, PrepareEmailReviewTool, AddEmailJournalEntriesTool]
 *   //    instances sharing one API client and one in-memory request store
 *
 * The assistant reads the mailbox with its own tools; this package never does. It turns each
 * email into identity keys (identity.js), checks them against the child's import history,
 * fixes the list the parent decides on, and submits approved emails one at a time. The API
 * authorizes every check and every addition itself.
 *
 * Registered only by the stdio server (src/index.js) for a parent's personal MCP token. The
 * library and schema-only modes never load this module's tools or its rules file.
 */

import { createHash } from 'node:crypto';
import { VMApiClient } from '../clients/vmApiClient.js';
import { normalizeAllowedTools } from '../lib/toolAccess.js';
import { EmailImportApi, CallBudget } from './importApi.js';
import { EmailImportRequests } from './importRequests.js';
import { resolveProcessTimeZone } from './searchPeriod.js';
import { BeginEmailImportTool } from './tools/beginEmailImport.js';
import { CheckEmailImportsTool } from './tools/checkEmailImports.js';
import { PrepareEmailReviewTool } from './tools/prepareEmailReview.js';
import { AddEmailJournalEntriesTool } from './tools/addEmailJournalEntries.js';

export const EMAIL_IMPORT_TOOL_CLASSES = Object.freeze([
  BeginEmailImportTool, CheckEmailImportsTool, PrepareEmailReviewTool, AddEmailJournalEntriesTool
]);

export const EMAIL_IMPORT_TOOL_NAMES = Object.freeze(['begin_email_import', 'check_email_imports',
  'prepare_email_review', 'add_email_journal_entries']);

/**
 * @param {SessionManager} sessionManager
 * @param {Object} apiOptions - token options for VMApiClient, and the closed tool list if any
 * @param {Object} [environment] - the clock, time zone and wait functions, replaceable in tests:
 *   now() -> Date, resolveTimeZone() -> IANA zone, sleep(ms, signal), random()
 */
export function createEmailImportTools(sessionManager, apiOptions = {}, environment = {}) {
  const apiClient = new VMApiClient(apiOptions);
  const now = environment.now || (() => new Date());
  const context = {
    sessionManager,
    apiClient,
    api: new EmailImportApi(apiClient, { sleep: environment.sleep, random: environment.random }),
    requests: new EmailImportRequests(),
    // Handles are bound to the credential by a fingerprint, so the token itself is never held in a request.
    credential: createHash('sha256').update(apiClient.token).digest('hex'),
    allowedTools: normalizeAllowedTools(apiOptions.allowedTools),
    now,
    resolveTimeZone: environment.resolveTimeZone || resolveProcessTimeZone,
    /** The 45 seconds one tool call has, from when the server received it. */
    budgetFor: (call = {}) => new CallBudget({ receivedAt: call.receivedAt, signal: call.signal, now: () => now().getTime() })
  };
  return EMAIL_IMPORT_TOOL_CLASSES.map(ToolClass => new ToolClass(context));
}
