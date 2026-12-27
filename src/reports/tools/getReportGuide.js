import { loadReportTexts } from '../reportTexts.js';

// Counting the request never keeps the parent waiting longer than this.
const RECORD_WAIT_MS = 3_000;

/** The questions, steps and page of one kind of report, for the assistant to follow. */
export class GetReportGuideTool {
  constructor(context) {
    this.context = context;
  }

  static get definition() {
    const texts = loadReportTexts();
    return {
      name: 'get_report_guide',
      description: texts.descriptionFor('get_report_guide'),
      inputSchema: {
        type: 'object',
        properties: { report: { type: 'string', enum: [...texts.reports], description: 'Which report the parent wants' } },
        required: ['report']
      }
    };
  }

  async execute({ report }, session, { signal } = {}) {
    const texts = loadReportTexts();
    if (!texts.reports.includes(report)) throw new Error(`There is no guide for that report. Send one of: ${texts.reports.join(', ')}.`);
    await this.recordRequest(report, signal);
    return texts.guideFor(report);
  }

  /** The guide is what the parent is waiting for, so a request that can't be counted is only noted. */
  async recordRequest(report, signal) {
    const waited = AbortSignal.timeout(RECORD_WAIT_MS);
    try {
      await this.context.apiClient.recordReportGuideRequest(report, {
        timeout: RECORD_WAIT_MS, signal: signal ? AbortSignal.any([signal, waited]) : waited
      });
    } catch (error) {
      this.context.noteUncountedGuide(error.name);
    }
  }
}
