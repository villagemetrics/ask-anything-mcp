import { createHash, randomUUID } from 'node:crypto';
import { assertToolAllowed } from '../../lib/toolAccess.js';
import { createLogger } from '../../utils/logger.js';
import { refusalMessage } from '../importApi.js';
import { ImportStateError } from '../importRequests.js';
import { PeriodError, resolveArrivalInstant } from '../searchPeriod.js';
import { loadWorkflowRules } from '../workflowRules.js';

const logger = createLogger('AddEmailJournalEntriesTool');

const MAX_ITEMS = 10;
// The API's cap on one email's text, in UTF-8 bytes. Longer text is refused, never cut.
const MAX_TEXT_BYTES = 32 * 1024;

const NOT_ATTEMPTED_REASONS = Object.freeze({
  deadline: 'There was not enough time left in this call. Send it again with the same list handle.',
  cancelled: 'The call was cancelled. Send it again with the same list handle.',
  saturated: 'VillageMetrics is busy saving other imports for this child. Send it again in a few minutes with the same list handle.',
  ended: 'The import request ended before this email was sent.'
});

/** Why one item was not sent. The message names no email content. */
class ItemRefusal extends Error {}

/**
 * Adds the emails on a fixed review list, one API request per email, in the list's order.
 * Each email keeps one attempt ID across retries, so an email that was saved without its
 * answer arriving is replayed, never added twice. Returns outcomes only, never email text.
 */
export class AddEmailJournalEntriesTool {
  constructor(context) {
    this.context = context;
  }

  static get definition() {
    return {
      name: 'add_email_journal_entries',
      description: loadWorkflowRules().descriptionFor('add_email_journal_entries'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          listHandle: { type: 'string', description: 'The listHandle from prepare_email_review.' },
          decision: {
            type: 'string', enum: ['approvedList', 'skipOnce'],
            description: '"approvedList" after the parent clearly said yes to this list; "skipOnce" only for a request begun with reviewMode "skipOnce".'
          },
          items: {
            type: 'array', minItems: 1, maxItems: MAX_ITEMS,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                candidateHandle: { type: 'string', description: 'The email\'s candidateHandle from check_email_imports.' },
                senderAddress: { type: 'string', description: 'The same sender address that was checked.' },
                senderName: { type: 'string', description: 'The sender\'s display name, when the email shows one.' },
                subject: { type: 'string', description: 'The same subject that was checked.' },
                arrivedAt: { type: 'string', description: 'The same arrival time that was checked.' },
                text: { type: 'string', description: 'The prepared plain text of the email: the sender\'s words, omission markers and photo description lines.' }
              },
              required: ['candidateHandle', 'senderAddress', 'arrivedAt', 'text']
            }
          }
        },
        required: ['listHandle', 'decision', 'items']
      }
    };
  }

  async execute(args, session, call) {
    const { context } = this;
    assertToolAllowed(context.allowedTools, this.constructor.definition.name);
    const { listHandle, decision, items } = args || {};
    const { request, list } = context.requests.resolveList(listHandle, session, context.credential);
    this.requireDecision(list, decision);
    this.requireListOrder(list, items);
    // One decision per list, fixed before the first email is sent.
    list.decision = decision;
    const budget = context.budgetFor(call);

    const results = [];
    let stop;
    let endedMessage;
    for (const item of items) {
      const candidate = request.candidates.get(item.candidateHandle);
      if (stop) {
        // Nothing more is sent, but an email answered in an earlier call keeps that answer.
        results.push(candidate.submission?.settled
          ? { candidateHandle: candidate.handle, ...candidate.submission.result, alreadyReported: true }
          : { candidateHandle: candidate.handle, outcome: 'not_attempted', reason: NOT_ATTEMPTED_REASONS[stop] });
        continue;
      }
      let addition;
      try {
        addition = this.additionFor(request, candidate, item);
      } catch (error) {
        if (!(error instanceof ItemRefusal)) throw error;
        results.push({ candidateHandle: candidate.handle, outcome: 'failed', reason: error.message, retryable: false });
        continue;
      }
      if (candidate.submission.settled) {
        // Already answered in an earlier call: the same outcome, reported once.
        results.push({ candidateHandle: candidate.handle, ...candidate.submission.result, alreadyReported: true });
        continue;
      }
      if (!budget.canStart()) {
        stop = budget.stopReason();
        results.push({ candidateHandle: candidate.handle, outcome: 'not_attempted', reason: NOT_ATTEMPTED_REASONS[stop] });
        continue;
      }

      const answer = await context.api.add(request.childId, addition, budget);
      if (answer.outcome === 'ended') {
        // Authority was lost or the permission changed: nothing more is sent for this request.
        context.requests.end(request);
        endedMessage = refusalMessage(answer.stop, answer.code, request.childLabel);
        stop = 'ended';
        results.push({ candidateHandle: candidate.handle, outcome: 'failed', reason: endedMessage, retryable: false });
        continue;
      }
      const result = this.resultFor(answer);
      candidate.submission.settled = result.outcome === 'added' || result.outcome === 'omit' ||
        (result.outcome === 'failed' && result.retryable === false);
      candidate.submission.result = result;
      results.push({ candidateHandle: candidate.handle, ...result });
      if (answer.stop) stop = answer.stop;
    }

    const count = outcome => results.filter(result => result.outcome === outcome && !result.alreadyReported).length;
    const summary = { added: count('added'), failed: count('failed'), uncertain: count('uncertain'), notAttempted: count('not_attempted') };
    const complete = !endedMessage && context.requests.isListSettled(request);
    // The request, and with it a skip-once instruction, ends when its list is done.
    if (complete) context.requests.end(request);
    logger.info({ event: 'email_import.added', ...summary, omitted: count('omit'), stop, complete }, 'Email import additions finished');

    return {
      child: request.childLabel,
      results,
      ...summary,
      complete,
      ...(endedMessage ? { ended: true, message: endedMessage } : {})
    };
  }

  requireDecision(list, decision) {
    if (decision !== 'approvedList' && decision !== 'skipOnce') throw new Error('decision must be "approvedList" or "skipOnce"');
    if (decision !== list.requiredDecision) {
      throw new ImportStateError(list.requiredDecision === 'approvedList'
        ? 'This request was not begun with reviewMode "skipOnce", so the parent must see this list and clearly say yes first. Then send decision "approvedList".'
        : 'This request was begun with reviewMode "skipOnce". Send decision "skipOnce".');
    }
    if (list.decision && list.decision !== decision) throw new ImportStateError('This list already has a different decision.');
  }

  requireListOrder(list, items) {
    if (!Array.isArray(items) || items.length < 1 || items.length > MAX_ITEMS) throw new Error(`items must hold 1 to ${MAX_ITEMS} emails`);
    let previous = -1;
    for (const item of items) {
      const position = list.candidateHandles.indexOf(item?.candidateHandle);
      if (position < 0) throw new ImportStateError('An item is not on this review list. Only the emails the parent was shown can be added.');
      if (position <= previous) throw new ImportStateError('Send the emails in the list\'s order, each one once per call.');
      previous = position;
    }
  }

  /**
   * The API request for one item, creating its attempt on first use. Refuses an item that
   * differs from the email its handle was checked as, or from what was first sent.
   */
  additionFor(request, candidate, item) {
    const senderAddress = typeof item.senderAddress === 'string' ? item.senderAddress.trim() : '';
    let arrivedAtMs;
    try {
      arrivedAtMs = resolveArrivalInstant(item.arrivedAt, { timeZone: request.timeZone, allowLocal: candidate.forwarded }).getTime();
    } catch (error) {
      if (!(error instanceof PeriodError)) throw error;
      arrivedAtMs = NaN;
    }
    if (senderAddress !== candidate.senderAddress || (item.subject ?? '') !== candidate.subject || arrivedAtMs !== candidate.arrivedAtMs) {
      throw new ItemRefusal('The sender, subject or arrival time differs from the email that was checked under this handle. Send exactly the values you checked.');
    }
    if (typeof item.text !== 'string' || !item.text.trim()) throw new ItemRefusal('The text is empty.');
    if (Buffer.byteLength(item.text, 'utf8') > MAX_TEXT_BYTES) {
      throw new ItemRefusal('The text is longer than the journal accepts for one email (32 KB). It was not shortened or sent.');
    }
    const senderName = typeof item.senderName === 'string' ? item.senderName.trim() : '';
    const digest = createHash('sha256').update(JSON.stringify([senderName, item.text])).digest('hex');
    if (!candidate.submission) candidate.submission = { attemptId: randomUUID(), digest, settled: false, result: null };
    if (candidate.submission.digest !== digest) {
      throw new ItemRefusal('This email was already sent with different text or sender name. An email cannot change after it was first sent.');
    }
    return {
      ...(candidate.exactKey ? { exactKey: candidate.exactKey } : {}),
      permissionVersion: candidate.permissionVersion,
      attemptId: candidate.submission.attemptId,
      arrivedAt: new Date(candidate.arrivedAtMs).toISOString(),
      timeZone: request.timeZone,
      senderAddress: candidate.senderAddress,
      ...(senderName ? { senderName } : {}),
      subject: candidate.subject,
      text: item.text,
      ...(candidate.forwarded ? { forwarded: true } : {})
    };
  }

  /** What the assistant is told about one answered item. */
  resultFor(answer) {
    switch (answer.outcome) {
      case 'added':
        return {
          outcome: 'added', journalEntryId: answer.journalEntryId, date: answer.date, analysis: answer.analysis,
          ...(answer.analysis === 'failed' ? { note: 'This email is saved, but its analysis failed. A parent or guardian can retry it from the Feed.' } : {})
        };
      case 'omit':
        return { outcome: 'omit' };
      case 'uncertain':
        return { outcome: 'uncertain', saved: answer.saved, reason: answer.reason };
      default:
        return { outcome: 'failed', reason: answer.reason, retryable: answer.retryable === true };
    }
  }
}
