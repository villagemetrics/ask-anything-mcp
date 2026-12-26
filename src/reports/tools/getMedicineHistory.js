import { requireWholeNumber } from '../../utils/answerPage.js';
import { isNamedTimeZone } from '../../emailImport/searchPeriod.js';
import { fillPage } from '../answerPage.js';
import { readMedicineHistory } from '../medicineHistory.js';
import { loadReportTexts } from '../reportTexts.js';

/** Every medicine the child has taken, stretch by stretch, with the comparisons a report may state. */
export class GetMedicineHistoryTool {
  constructor(context) {
    this.context = context;
  }

  static get definition() {
    return {
      name: 'get_medicine_history',
      description: loadReportTexts().descriptionFor('get_medicine_history'),
      inputSchema: {
        type: 'object',
        properties: {
          offset: { type: 'integer', minimum: 0, description: 'How many of the newest stretches to skip (default: 0). Use nextOffset from the answer before.' }
        }
      }
    };
  }

  async execute({ offset = 0 }, session) {
    requireWholeNumber('offset', offset, 0);
    const { apiClient, sessionManager, timeZone } = this.context;
    const { childId, childName } = sessionManager.getSelectedChild(session.sessionId);
    const { comparisons, through, stretches, ...rest } = await readMedicineHistory(apiClient, childId, isNamedTimeZone(timeZone) ? timeZone : null);
    const { answer, taken } = fillPage(stretches.slice(offset), shown => {
      const next = offset + shown.length;
      return { childName, comparisons, through, nextOffset: next < stretches.length ? next : null, ...rest, stretches: shown };
    });
    if (!taken && offset < stretches.length) throw new Error('The medicine history is too long to send.');
    return answer;
  }
}
