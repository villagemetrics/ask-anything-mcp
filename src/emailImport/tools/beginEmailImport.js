import { assertToolAllowed } from '../../lib/toolAccess.js';
import { createLogger } from '../../utils/logger.js';
import { normalizeSenderAddress } from '../identity.js';
import { refusalMessage } from '../importApi.js';
import { computeSearchPeriod, PeriodError } from '../searchPeriod.js';
import { loadWorkflowRules, sharingNotice } from '../workflowRules.js';

const logger = createLogger('BeginEmailImportTool');

const CALENDAR_DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';

/**
 * Starts one import request: fixes the child and the review mode, freezes the request time
 * and the importer's time zone, proves VillageMetrics will accept imports for this child,
 * selects the child for the approval, and returns the window to search, the parents' and
 * guardians' addresses and the workflow rules. The sources the parent named stay in the
 * conversation: they are not an input and never reach VillageMetrics.
 */
export class BeginEmailImportTool {
  constructor(context) {
    this.context = context;
  }

  static get definition() {
    return {
      name: 'begin_email_import',
      description: loadWorkflowRules().descriptionFor('begin_email_import'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          childId: { type: 'string', minLength: 1, description: 'The childId of the one child, from list_children.' },
          reviewMode: {
            type: 'string', enum: ['review', 'skipOnce'], default: 'review',
            description: '"skipOnce" only when the parent explicitly said, in this request, to add without showing the list first.'
          },
          periodStart: { type: 'string', pattern: CALENDAR_DATE_PATTERN, description: 'First local calendar day (YYYY-MM-DD) of a period the parent named. Omit otherwise.' },
          periodEnd: { type: 'string', pattern: CALENDAR_DATE_PATTERN, description: 'Last local calendar day (YYYY-MM-DD) of a named period that ends before today. Omit otherwise.' }
        },
        required: ['childId']
      }
    };
  }

  async execute(args, session, call) {
    const { context } = this;
    assertToolAllowed(context.allowedTools, this.constructor.definition.name);
    const { childId, reviewMode, periodStart, periodEnd } = this.validated(args || {});
    // Decided from this request's approval before anything else, so a missing zone is never
    // blamed when the permission itself is off.
    if (context.grant.allowChanges !== true) return this.notStarted('MCP_CHANGES_DISABLED', refusalMessage('refused', 'MCP_CHANGES_DISABLED'));

    let timeZone;
    let period;
    const requestInstant = new Date(Math.floor(context.now().getTime() / 1000) * 1000);
    try {
      timeZone = context.resolveTimeZone();
    } catch (error) {
      if (error instanceof PeriodError) return this.notStarted('no_time_zone', error.message);
      throw error;
    }
    try {
      period = computeSearchPeriod({ requestInstant, timeZone, periodStart, periodEnd });
    } catch (error) {
      if (error instanceof PeriodError) return this.notStarted('invalid_period', error.message);
      throw error;
    }
    if (period.refused) {
      return this.notStarted(period.refused, 'That period ended more than a year ago. The journal takes no email older than a year, so nothing in it can be added.');
    }

    let child;
    try {
      child = await this.findChild(childId, session);
    } catch (error) {
      const status = error.response?.status;
      logger.warn({ event: 'email_import.children_read_failed', status }, 'Could not list the children for an email import');
      if (status === 401) return this.notStarted('unauthorized', refusalMessage('unauthorized'));
      return this.notStarted('unavailable', 'VillageMetrics could not be reached to start the import. No mail was searched and nothing was added. Try again in a few minutes.');
    }
    if (!child) {
      // The list holds only the children the person is a parent or guardian of now.
      return this.notStarted('not_parent_or_guardian', 'Only a parent or guardian of a child can import email for them, and that childId is not a child of yours in VillageMetrics. Call list_children for the children you can import for.');
    }
    const childLabel = child.preferredName || child.fullName;
    const budget = context.budgetFor(call);

    // The authorization probe: an empty check, before any mail search. Its answer is also the
    // only place the parents' and guardians' addresses come from.
    const probe = await context.api.check(childId, [], budget);
    if (probe.outcome === 'ended') return this.notStarted(probe.code || probe.stop, refusalMessage(probe.stop, probe.code, childLabel));
    if (probe.outcome !== 'checked' || typeof probe.permissionVersion !== 'string' || !Array.isArray(probe.parentsAndGuardians)) {
      return this.notStarted('unavailable', 'VillageMetrics could not be reached to start the import. No mail was searched and nothing was added. Try again in a few minutes.');
    }
    const parentsAndGuardians = probe.parentsAndGuardians
      .filter(parent => typeof parent?.address === 'string' && parent.address.trim())
      .map(parent => ({ name: typeof parent.name === 'string' && parent.name ? parent.name : parent.address, address: parent.address }));

    // The import works on the approval's selected child: selecting it here ends any request
    // begun for another child, and the request begun below replaces any earlier one for this child.
    await context.sessionManager.setSelectedChild(session.sessionId, childId, child.fullName);
    const request = await context.requests.begin(childId, {
      permissionVersion: probe.permissionVersion, reviewMode, requestInstant, timeZone,
      receivedFrom: period.receivedFrom, receivedThrough: period.receivedThrough,
      parentAddresses: new Set(parentsAndGuardians.map(parent => normalizeSenderAddress(parent.address)))
    });
    const rules = loadWorkflowRules();
    logger.info({ event: 'email_import.begun', reviewMode, periodNamed: !!(periodStart || periodEnd), periodShortened: period.periodShortened },
      'Email import request started');

    return {
      started: true,
      requestHandle: request.handle,
      child: childLabel,
      reviewMode,
      receivedFrom: period.receivedFrom,
      receivedThrough: period.receivedThrough,
      gmailSearchTerm: period.gmailSearchTerm,
      periodShortened: period.periodShortened,
      timeZone,
      sharingNotice: sharingNotice(childLabel),
      parentsAndGuardians,
      rulesVersion: rules.version,
      rules: rules.fullRules
    };
  }

  validated(args) {
    const { childId, reviewMode = 'review', periodStart, periodEnd } = args;
    if (typeof childId !== 'string' || !childId) throw new Error('childId is required: the ID of one child from list_children');
    if (!['review', 'skipOnce'].includes(reviewMode)) throw new Error('reviewMode must be "review" or "skipOnce"');
    return { childId, reviewMode, periodStart, periodEnd };
  }

  notStarted(reason, message) {
    logger.info({ event: 'email_import.not_started', reason }, 'Email import request did not start');
    return { started: false, reason, message };
  }

  /** The one child with this ID among the children this approval reaches. */
  async findChild(childId, session) {
    const { apiClient, sessionManager } = this.context;
    let child = session.childrenCache?.find(candidate => candidate.childId === childId);
    if (!child) {
      const children = await apiClient.getChildren();
      sessionManager.updateSession(session.sessionId, { childrenCache: children });
      child = children.find(candidate => candidate.childId === childId);
    }
    return child || null;
  }
}
