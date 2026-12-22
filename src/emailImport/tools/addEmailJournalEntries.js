import { assertToolAllowed } from '../../lib/toolAccess.js';
import { createLogger } from '../../utils/logger.js';
import { refusalMessage, UNCONFIRMED_AT_END } from '../importApi.js';
import { ImportBusyError, ImportStateError, sha256 } from '../importRequests.js';
import { liveRequest, PermissionStopped, startingOverWhenBusy, valuesDigestOf } from '../liveRequest.js';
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

const UNCONFIRMED_UNSENT = 'An earlier call did not confirm whether this email was saved, and this call ended before it could be sent again. ' +
  'Send it again with the same list handle: an email already saved is never added twice.';
const UNCONFIRMED_REFUSED = 'It was not sent again. An earlier call did not confirm whether this email was saved, so it may be in the journal. ' +
  'Send it again exactly as it was first sent, with the same list handle: an email already saved is never added twice.';

/** Why one item was not sent. The message names no email content. */
class ItemRefusal extends Error {}

/**
 * The import request stopped being the live one partway through a call: another conversation
 * of the same approval began a new import or changed the selected child. What the call has
 * already confirmed is still reported. (A busy request is different: the call starts over.)
 */
const endedMeanwhile = error => error instanceof ImportStateError && !(error instanceof ImportBusyError);

/**
 * Adds the emails on a fixed review list, one API request per email, in the list's order.
 * Each email keeps one attempt ID across retries from any call, so an email that was saved
 * without its answer arriving is replayed, never added twice. Returns outcomes only, never
 * email text, and stores outcomes as codes.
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
    assertToolAllowed(this.context.allowedTools, this.constructor.definition.name);
    return startingOverWhenBusy(() => this.run(args, session, call));
  }

  async run(args, session, call) {
    const { context } = this;
    const { listHandle, decision, items } = args || {};
    let live;
    try {
      live = await liveRequest(context, session, () => context.requests.resolveList(listHandle, session), { reportWhenOff: true });
    } catch (error) {
      // The parent turned the permission off, or off and on, since this import's last call.
      // Nothing is sent, and the answer still says what the request holds.
      if (error instanceof PermissionStopped && error.resolved) return this.stoppedBeforeSending(error.resolved, items, error.message);
      throw error;
    }
    const { request, list } = live;
    this.requireDecision(list, decision);
    this.requireListOrder(list, items);
    // One decision per list, fixed before the first email is sent.
    await context.requests.freezeDecision(request, decision);
    const budget = context.budgetFor(call);

    const results = [];
    let stop;
    let endedMessage;
    for (const item of items) {
      const candidate = request.candidates.get(item.candidateHandle);
      // What an earlier call left unconfirmed, read before this call touches the email.
      let unconfirmedBefore = context.requests.unconfirmed(candidate);
      if (stop) {
        results.push(this.notSent(candidate, stop, unconfirmedBefore));
        continue;
      }
      let addition;
      try {
        addition = await this.additionFor(request, candidate, item);
      } catch (error) {
        if (endedMeanwhile(error)) {
          // The request ended before this email's attempt was fixed, so it was never sent.
          stop = 'ended';
          endedMessage = error.message;
          results.push(this.notSent(candidate, stop, unconfirmedBefore));
          continue;
        }
        if (!(error instanceof ItemRefusal)) throw error;
        // Refusing what was sent now says nothing about what an earlier call sent: an answer
        // already stored stands, and an email never confirmed may be saved.
        if (context.requests.isSettled(candidate)) results.push(this.reported(candidate));
        else results.push(unconfirmedBefore
          ? { candidateHandle: candidate.handle, outcome: 'uncertain', saved: unconfirmedBefore.saved, reason: `${error.message} ${UNCONFIRMED_REFUSED}` }
          : { candidateHandle: candidate.handle, outcome: 'failed', reason: error.message, retryable: false });
        continue;
      }
      if (context.requests.isSettled(candidate)) {
        // Already answered in an earlier call: the same outcome, reported once.
        results.push(this.reported(candidate));
        continue;
      }
      // Before each addition: not cancelled, ten seconds left and, on the earlier protocol, the call still running.
      if (!(await budget.confirm())) {
        stop = budget.stopReason();
        results.push(this.notSent(candidate, stop, unconfirmedBefore));
        continue;
      }
      // An email refused earlier with nothing saved is in flight again from here.
      try {
        if (await context.requests.markSentAgain(request, candidate)) {
          // Another call moved it on first: its stored answer stands, or its attempt is the one unconfirmed.
          if (context.requests.isSettled(candidate)) {
            results.push(this.reported(candidate));
            continue;
          }
          unconfirmedBefore = context.requests.unconfirmed(candidate);
        }
      } catch (error) {
        if (!endedMeanwhile(error)) throw error;
        stop = 'ended';
        endedMessage = error.message;
        results.push(this.notSent(candidate, stop, unconfirmedBefore));
        continue;
      }

      const answer = await context.api.add(request.childId, addition, budget, { unconfirmed: unconfirmedBefore });
      if (answer.outcome === 'ended') {
        // Authority was lost or the permission changed: nothing more is sent for this request.
        await context.requests.end(request);
        endedMessage = refusalMessage(answer.stop, answer.code, request.childLabel);
        stop = 'ended';
        // An earlier request for this email, in this call or a previous one, may have saved it
        // without its answer arriving. The refusal does not settle that, so it stays uncertain.
        results.push(answer.unconfirmed
          ? { candidateHandle: candidate.handle, outcome: 'uncertain', saved: answer.unconfirmed.saved, reason: UNCONFIRMED_AT_END }
          : { candidateHandle: candidate.handle, outcome: 'failed', reason: endedMessage, retryable: false });
        continue;
      }
      const result = this.resultFor(answer);
      // Only the call that stores an outcome reports it; a call that lost that race passes on what is stored.
      let first;
      try {
        first = await context.requests.settle(request, candidate, { ...result, code: answer.code });
      } catch (error) {
        if (!endedMeanwhile(error)) throw error;
        // The request ended while the API was answering. The API's answer stands and is reported
        // with everything confirmed before it; nothing more is sent.
        stop = 'ended';
        endedMessage = error.message;
        results.push({ candidateHandle: candidate.handle, ...result });
        continue;
      }
      results.push(first ? { candidateHandle: candidate.handle, ...result } : this.reported(candidate));
      if (answer.stop) stop = answer.stop;
    }

    const complete = !endedMessage && await context.requests.readListSettled(request);
    // The request, and with it a skip-once instruction, ends when its list is done.
    if (complete) await context.requests.end(request);
    return this.answer(request, list, results, { stop, complete, endedMessage });
  }

  /**
   * The answer of a call that sent nothing because the permission had changed before it
   * arrived: each item it carried, as far as the request knows it, and the rest of the list.
   */
  stoppedBeforeSending({ request, list }, items, message) {
    const onList = new Set(list.candidateHandles);
    const results = [];
    for (const item of Array.isArray(items) ? items : []) {
      const handle = item?.candidateHandle;
      if (!onList.delete(handle)) continue;
      const candidate = request.candidates.get(handle);
      results.push(this.notSent(candidate, 'ended', this.context.requests.unconfirmed(candidate)));
    }
    return this.answer(request, list, results, { stop: 'ended', complete: false, endedMessage: message });
  }

  answer(request, list, results, { stop, complete, endedMessage }) {
    const count = outcome => results.filter(result => result.outcome === outcome && !result.alreadyReported).length;
    const summary = { added: count('added'), failed: count('failed'), uncertain: count('uncertain'), notAttempted: count('not_attempted') };
    const earlier = endedMessage ? this.earlierOutcomes(request, list, results) : {};
    const earlierCount = Object.values(earlier).reduce((total, emails) => total + emails.length, 0);
    logger.info({ event: 'email_import.added', ...summary, omitted: count('omit'), earlier: earlierCount, stop, complete }, 'Email import additions finished');
    return {
      child: request.childLabel,
      results,
      ...summary,
      complete,
      ...(endedMessage ? { ended: true, message: endedMessage } : {}),
      ...(earlierCount ? { earlierOutcomes: earlier } : {})
    };
  }

  /** An email answered in an earlier call: the same outcome, in no total of this call. */
  reported(candidate) {
    return { candidateHandle: candidate.handle, ...this.storedResult(candidate), alreadyReported: true };
  }

  /**
   * An item this call did not send. One answered in an earlier call keeps that answer, and one
   * an earlier call could not confirm stays uncertain: it may be saved. Once the import has
   * ended, an earlier refusal that could have been tried again is its answer too.
   */
  notSent(candidate, stop, unconfirmedBefore) {
    if (this.context.requests.isSettled(candidate) || (stop === 'ended' && candidate.status === 'retry')) return this.reported(candidate);
    if (unconfirmedBefore) {
      return { candidateHandle: candidate.handle, outcome: 'uncertain', saved: unconfirmedBefore.saved, reason: stop === 'ended' ? UNCONFIRMED_AT_END : UNCONFIRMED_UNSENT };
    }
    return { candidateHandle: candidate.handle, outcome: 'not_attempted', reason: NOT_ATTEMPTED_REASONS[stop] };
  }

  /**
   * What an ended import holds for the emails of its list that this call did not carry, by
   * outcome: each one an earlier call stored, and each email whose save was never confirmed.
   * Nothing more can be asked of an ended request, so this is the last word on them. Kept to
   * handles and codes, so that a whole list of 2,000 stays near the size of its review.
   *
   *   { added: [handle], failed: [{ candidateHandle, code }], uncertain: [{ candidateHandle, saved }], omit: [handle] }
   */
  earlierOutcomes(request, list, results) {
    const { requests } = this.context;
    const carried = new Set(results.map(result => result.candidateHandle));
    const earlier = { added: [], failed: [], uncertain: [], omit: [] };
    for (const handle of list.candidateHandles) {
      if (carried.has(handle)) continue;
      const candidate = request.candidates.get(handle);
      const unconfirmed = requests.unconfirmed(candidate);
      if (unconfirmed) earlier.uncertain.push({ candidateHandle: handle, saved: unconfirmed.saved });
      else if (candidate.status === 'added' || candidate.status === 'omit') earlier[candidate.status].push(handle);
      // Refused for good, or refused in a way that could have been tried again: not saved either way.
      else if (candidate.status === 'failed' || candidate.status === 'retry') {
        earlier.failed.push({ candidateHandle: handle, ...(candidate.outcomeCode ? { code: candidate.outcomeCode } : {}) });
      }
    }
    return Object.fromEntries(Object.entries(earlier).filter(([, emails]) => emails.length));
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
  async additionFor(request, candidate, item) {
    const senderAddress = typeof item.senderAddress === 'string' ? item.senderAddress.trim() : '';
    const subject = typeof item.subject === 'string' ? item.subject : '';
    let arrivedAtMs;
    try {
      arrivedAtMs = resolveArrivalInstant(item.arrivedAt, { timeZone: request.timeZone, allowLocal: candidate.forwarded }).getTime();
    } catch (error) {
      if (!(error instanceof PeriodError)) throw error;
      arrivedAtMs = NaN;
    }
    // Only a digest of the checked values is kept, so the item itself must carry them again.
    if (valuesDigestOf({ senderAddress, subject, arrivedAtMs, forwarded: candidate.forwarded }) !== candidate.valuesDigest) {
      throw new ItemRefusal('The sender, subject or arrival time differs from the email that was checked under this handle. Send exactly the values you checked.');
    }
    if (typeof item.text !== 'string' || !item.text.trim()) throw new ItemRefusal('The text is empty.');
    if (Buffer.byteLength(item.text, 'utf8') > MAX_TEXT_BYTES) {
      throw new ItemRefusal('The text is longer than the journal accepts for one email (32 KB). It was not shortened or sent.');
    }
    const senderName = typeof item.senderName === 'string' ? item.senderName.trim() : '';
    const digest = sha256(JSON.stringify([senderName, item.text]));
    const attempt = await this.context.requests.freezeAttempt(request, candidate, digest);
    if (attempt.digest !== digest) {
      throw new ItemRefusal('This email was already sent with different text or sender name. An email cannot change after it was first sent.');
    }
    return {
      ...(candidate.exactKey ? { exactKey: candidate.exactKey } : {}),
      permissionVersion: request.permissionVersion,
      attemptId: attempt.attemptId,
      arrivedAt: new Date(arrivedAtMs).toISOString(),
      timeZone: request.timeZone,
      senderAddress,
      ...(senderName ? { senderName } : {}),
      subject,
      text: item.text,
      ...(candidate.forwarded ? { forwarded: true } : {})
    };
  }

  /** An outcome answered in an earlier call, rebuilt from the codes kept for it. */
  storedResult(candidate) {
    if (candidate.status === 'added') {
      return this.resultFor({ outcome: 'added', journalEntryId: candidate.journalEntryId, date: candidate.date, analysis: candidate.analysis });
    }
    if (candidate.status === 'omit') return { outcome: 'omit' };
    return {
      outcome: 'failed', retryable: false,
      reason: `VillageMetrics refused this email${candidate.outcomeCode ? ` (${candidate.outcomeCode})` : ''}. It was not saved.`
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
