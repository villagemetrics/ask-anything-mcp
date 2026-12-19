import { assertToolAllowed } from '../../lib/toolAccess.js';
import { createLogger } from '../../utils/logger.js';
import { normalizeSenderAddress } from '../identity.js';
import { refusalMessage } from '../importApi.js';
import { computeSearchPeriod, PeriodError } from '../searchPeriod.js';
import { loadWorkflowRules, sharingNotice } from '../workflowRules.js';

const logger = createLogger('BeginEmailImportTool');

const CALENDAR_DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';

/** The API's one invite rule (api/services/villageAccess.js), applied to a village row as the API returns it. */
function hasAcceptedMembership(member) {
  const accepted = typeof member.inviteAcceptedOn === 'string' && Number.isFinite(Date.parse(member.inviteAcceptedOn));
  const originalParent = member.caregiverType === 'parentGuardian' &&
    !Object.prototype.hasOwnProperty.call(member, 'inviteAcceptedOn') && !member.inviteCode;
  return accepted || originalParent;
}

/**
 * Starts one import request: fixes the child, the sources and the review mode, freezes the
 * request time and the importer's time zone, proves VillageMetrics will accept imports for
 * this child, and returns the window to search, the parents' and guardians' addresses and
 * the workflow rules.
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
          sources: {
            type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 200 },
            description: 'The schools, organizations or people the parent named, in the parent\'s words. Kept on this computer; never sent to VillageMetrics.'
          },
          reviewMode: {
            type: 'string', enum: ['review', 'skipOnce'], default: 'review',
            description: '"skipOnce" only when the parent explicitly said, in this request, to add without showing the list first.'
          },
          periodStart: { type: 'string', pattern: CALENDAR_DATE_PATTERN, description: 'First local calendar day (YYYY-MM-DD) of a period the parent named. Omit otherwise.' },
          periodEnd: { type: 'string', pattern: CALENDAR_DATE_PATTERN, description: 'Last local calendar day (YYYY-MM-DD) of a named period that ends before today. Omit otherwise.' }
        },
        required: ['childId', 'sources']
      }
    };
  }

  async execute(args, session, call) {
    const { context } = this;
    assertToolAllowed(context.allowedTools, this.constructor.definition.name);
    const { childId, sources, reviewMode, periodStart, periodEnd } = this.validated(args || {});

    // A new request replaces the one before it, whatever becomes of this one.
    context.requests.abandon(session);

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
      // A personal token lists only the children its holder is a parent or guardian of.
      return this.notStarted('not_parent_or_guardian', 'Only a parent or guardian of a child can import email for them, and that childId is not a child of yours in VillageMetrics. Call list_children for the children you can import for.');
    }
    const childLabel = child.preferredName || child.fullName;
    const budget = context.budgetFor(call);

    // The authorization probe: an empty check, before the village read and any mail search.
    const probe = await context.api.check(childId, [], budget);
    if (probe.outcome === 'ended') return this.notStarted(probe.code || probe.stop, refusalMessage(probe.stop, probe.code, childLabel));
    if (probe.outcome !== 'checked' || typeof probe.permissionVersion !== 'string') {
      return this.notStarted('unavailable', 'VillageMetrics could not be reached to start the import. No mail was searched and nothing was added. Try again in a few minutes.');
    }

    let parentsAndGuardians;
    try {
      const village = await context.apiClient.getVillageRows(childId, { timeout: budget.requestTimeout(), signal: budget.signal });
      parentsAndGuardians = this.parentsAndGuardians(village);
    } catch (error) {
      logger.warn({ event: 'email_import.village_read_failed', status: error.response?.status }, 'Could not read the village for an email import');
      return this.notStarted('unavailable', 'VillageMetrics could not list this child\'s parents and guardians, which the import needs to recognize forwarded reports. No mail was searched and nothing was added. Try again in a few minutes.');
    }

    context.sessionManager.setSelectedChild(session.sessionId, childId, child.fullName);
    const request = context.requests.begin(session, context.credential, {
      childId, childLabel, sources, reviewMode, requestInstant, timeZone,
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
    const { childId, sources, reviewMode = 'review', periodStart, periodEnd } = args;
    if (typeof childId !== 'string' || !childId) throw new Error('childId is required: the ID of one child from list_children');
    if (!Array.isArray(sources) || sources.length === 0 || sources.some(source => typeof source !== 'string' || !source.trim())) {
      throw new Error('sources is required: the schools, organizations or people the parent named');
    }
    if (!['review', 'skipOnce'].includes(reviewMode)) throw new Error('reviewMode must be "review" or "skipOnce"');
    return { childId, sources: sources.map(source => source.trim()), reviewMode, periodStart, periodEnd };
  }

  notStarted(reason, message) {
    logger.info({ event: 'email_import.not_started', reason }, 'Email import request did not start');
    return { started: false, reason, message };
  }

  /** The one child with this ID among the children this token reaches. */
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

  /** Each active parent or guardian with an address on their account, one entry per address. */
  parentsAndGuardians(village) {
    const byAddress = new Map();
    for (const member of village) {
      if (member?.caregiverType !== 'parentGuardian' || !hasAcceptedMembership(member)) continue;
      if (typeof member.email !== 'string' || !member.email.trim()) continue;
      const address = member.email.trim();
      const key = normalizeSenderAddress(address);
      if (!byAddress.has(key)) byAddress.set(key, { name: member.fullName || member.name || address, address });
    }
    return [...byAddress.values()];
  }
}
