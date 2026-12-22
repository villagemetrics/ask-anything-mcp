import { assertToolAllowed } from '../../lib/toolAccess.js';
import { createLogger } from '../../utils/logger.js';
import { MAX_LIST_SIZE } from '../importRequests.js';
import { answerWhenStopped, liveRequest, startingOverWhenBusy } from '../liveRequest.js';
import { loadWorkflowRules, sharingNotice } from '../workflowRules.js';

const logger = createLogger('PrepareEmailReviewTool');

/**
 * Fixes the ordered set of checked emails put to the parent, before the assistant presents
 * it, and closes discovery for the request. The list handle it returns stands for that set
 * of originals alone; add_email_journal_entries accepts nothing outside it.
 */
export class PrepareEmailReviewTool {
  constructor(context) {
    this.context = context;
  }

  static get definition() {
    return {
      name: 'prepare_email_review',
      description: loadWorkflowRules().descriptionFor('prepare_email_review'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          requestHandle: { type: 'string', description: 'The requestHandle from begin_email_import.' },
          candidateHandles: {
            type: 'array', minItems: 1, maxItems: MAX_LIST_SIZE, items: { type: 'string' },
            description: 'The candidateHandle of each new email you will present, in the order you will present them.'
          }
        },
        required: ['requestHandle', 'candidateHandles']
      }
    };
  }

  async execute(args, session) {
    assertToolAllowed(this.context.allowedTools, this.constructor.definition.name);
    return startingOverWhenBusy(() => this.run(args, session));
  }

  async run(args, session) {
    const { context } = this;
    const { requestHandle, candidateHandles } = args || {};
    // The permission and the person's role over the child are current as of this request.
    let request;
    try {
      request = await liveRequest(context, session, () => context.requests.resolve(requestHandle, session));
    } catch (error) {
      return answerWhenStopped(context, error);
    }
    const list = await context.requests.freezeList(request, candidateHandles);
    logger.info({ event: 'email_import.list_fixed', size: list.candidateHandles.length, reviewMode: request.reviewMode }, 'Email import review list fixed');

    const skipping = list.requiredDecision === 'skipOnce';
    return {
      listHandle: list.handle,
      child: request.childLabel,
      audience: sharingNotice(request.childLabel),
      emailCount: list.candidateHandles.length,
      reviewMode: request.reviewMode,
      decisionToSend: list.requiredDecision,
      next: skipping
        ? 'The parent told you to skip the list for this request. Call add_email_journal_entries with decision "skipOnce".'
        : 'Present this list to the parent once, with the child and the audience, and wait. Call add_email_journal_entries with decision "approvedList" only after the parent clearly says yes.'
    };
  }
}
