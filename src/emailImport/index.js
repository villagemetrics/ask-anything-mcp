/**
 * Email import for the hosted VillageMetrics tools: four tools that let a parent's Claude add
 * emails from a school or therapist to their child's journal.
 *
 *   const tools = createEmailImportTools(sessionManager, apiOptions, { rows, grant });
 *   // -> [BeginEmailImportTool, CheckEmailImportsTool, PrepareEmailReviewTool, AddEmailJournalEntriesTool]
 *   //    instances sharing one API client and one stored-request reader
 *
 * The assistant reads the mailbox with its own tools; this package never does. It turns each
 * email into identity keys (identity.js), checks them against the child's import history,
 * fixes the list the parent decides on, and submits approved emails one at a time. The API
 * authorizes every check and every addition itself.
 *
 * Registered only by the hosted function (hosted/src/toolServer.js), for one request's
 * approval. The stdio server, the library and the schema-only modes never load this module's
 * tools or its rules file.
 */

import { VMApiClient } from '../clients/vmApiClient.js';
import { normalizeAllowedTools } from '../lib/toolAccess.js';
import { EmailImportApi, CallBudget } from './importApi.js';
import { ImportRequests } from './importRequests.js';
import { resolveApprovalTimeZone } from './searchPeriod.js';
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
 * @param {Object} apiOptions - credential options for VMApiClient, and the closed tool list if any
 * @param {Object} environment
 * @param {Object} environment.rows - where import requests are stored (importRequests.js)
 * @param {Object} environment.grant - this request's approval: connectionId, allowChanges,
 *   permissionVersion and timeZone, as the credential exchange returned them
 * @param {Function} [environment.now] - () => Date, and sleep(ms, signal) and random(), replaceable in tests
 */
export function createEmailImportTools(sessionManager, apiOptions = {}, environment = {}) {
  const { rows, grant } = environment;
  if (!rows || !grant?.connectionId) throw new Error('Email import needs its request storage and the approval it runs under');
  const apiClient = new VMApiClient(apiOptions);
  const now = environment.now || (() => new Date());
  const context = {
    sessionManager,
    apiClient,
    api: new EmailImportApi(apiClient, { sleep: environment.sleep, random: environment.random }),
    requests: new ImportRequests({ rows, connectionId: grant.connectionId, now }),
    grant,
    allowedTools: normalizeAllowedTools(apiOptions.allowedTools),
    now,
    resolveTimeZone: () => resolveApprovalTimeZone(grant.timeZone),
    /** The 45 seconds one tool call has, from when the server received it. */
    budgetFor: (call = {}) => new CallBudget({
      receivedAt: call.receivedAt, signal: call.signal, confirmRunning: call.confirmRunning, now: () => now().getTime()
    })
  };
  return EMAIL_IMPORT_TOOL_CLASSES.map(ToolClass => new ToolClass(context));
}
