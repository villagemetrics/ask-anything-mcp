/**
 * Report tools for the hosted VillageMetrics tools: a guide to each kind of report, and the records
 * a report is made from, with every average and comparison already worked out.
 *
 *   const tools = createReportTools(sessionManager, apiOptions, { timeZone, noteUncountedGuide });
 *   // -> [GetReportGuideTool, ReadJournalEntriesTool, GetDayScoresTool, GetMedicineHistoryTool, CheckComparisonsTool]
 *   const instructions = loadReportInstructions();   // what tells an assistant to ask for a guide first
 *
 * The assistant writes the report; nothing here does. Registered only by the hosted function
 * (hosted/src/toolServer.js). The library's own list of tools, which Ask Anything uses, never has these.
 */
import { VMApiClient } from '../clients/vmApiClient.js';
import { loadReportTexts } from './reportTexts.js';
import { CheckComparisonsTool } from './tools/checkComparisons.js';
import { GetDayScoresTool } from './tools/getDayScores.js';
import { GetMedicineHistoryTool } from './tools/getMedicineHistory.js';
import { GetReportGuideTool } from './tools/getReportGuide.js';
import { ReadJournalEntriesTool } from './tools/readJournalEntries.js';

const REPORT_TOOL_CLASSES = [GetReportGuideTool, ReadJournalEntriesTool, GetDayScoresTool, GetMedicineHistoryTool, CheckComparisonsTool];

/**
 * @param {SessionManager} sessionManager
 * @param {Object} apiOptions - credential options for VMApiClient
 * @param {Object} environment
 * @param {string|null} environment.timeZone - the zone kept with the parent's approval, or null
 * @param {Function} environment.noteUncountedGuide - told the error's name when a guide request could not be recorded
 */
export function createReportTools(sessionManager, apiOptions, { timeZone, noteUncountedGuide }) {
  const context = { sessionManager, apiClient: new VMApiClient(apiOptions), timeZone, noteUncountedGuide };
  return REPORT_TOOL_CLASSES.map(ToolClass => new ToolClass(context));
}

export const loadReportInstructions = () => loadReportTexts().instructions;
