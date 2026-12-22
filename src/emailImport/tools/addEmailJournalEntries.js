import { randomUUID } from 'node:crypto';
import { assertToolAllowed } from '../../lib/toolAccess.js';
import { createLogger } from '../../utils/logger.js';
import { refusalMessage, UNCONFIRMED_AT_END } from '../importApi.js';
import { ImportBusyError, ImportStateError, sha256 } from '../importRequests.js';
import { earlierOutcomes, liveRequest, PermissionStopped, startingOverWhenBusy, valuesDigestOf } from '../liveRequest.js';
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

const UNCONFIRMED_ELSEWHERE = 'Another call sent this email at the same time and has not confirmed whether it was saved, so it may be in the journal. ' +
  'Send it again, or start a new import if this one has ended: an email already saved is never added twice.';
const SENT_DIFFERENTLY = 'This email was already sent with different text or sender name. An email cannot change after it was first sent.';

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
      live = await liveRequest(context, session, () => context.requests.resolveList(listHandle, session));
    } catch (error) {
      // The parent turned the permission off, or off and on, since this import's last call.
      // Nothing is sent, and the answer still says what the request holds.
      if (error instanceof PermissionStopped && error.request) return this.stoppedBeforeSending(error.request, items, error.message);
      throw error;
    }
    const { requests } = context;
    const { request, list } = live;
    this.requireDecision(list, decision);
    this.requireListOrder(list, items);
    const budget = context.budgetFor(call);
    // Marks each email this call sends as sent by it (importRequests.js, markSending).
    const sendId = randomUUID();

    // One entry per item, in order: its result, or a function that reads it from the candidate.
    // Another call may be adding the same emails right now, so whatever this call did not settle
    // itself is worked out at the end, from what is stored then.
    const entries = [];
    let stop;
    let endedMessage;
    // Whether the request was ended by something other than a refusal this call met itself.
    let endedElsewhere = false;
    const end = message => { stop = 'ended'; endedMessage = message; };
    const sendNothingMore = error => {
      if (!endedMeanwhile(error)) throw error;
      endedElsewhere = true;
      end(error.message);
    };

    // One decision per list, fixed before the first email is sent.
    try {
      await requests.freezeDecision(request, decision);
    } catch (error) {
      sendNothingMore(error);
    }
    for (const item of items) {
      const candidate = request.candidates.get(item.candidateHandle);
      const push = result => entries.push({ candidate, result });
      const notSent = () => this.notSent(candidate, stop);
      if (stop) {
        push(notSent);
        continue;
      }
      if (requests.isSettled(candidate)) {
        // Already answered in an earlier call: the same outcome, reported once.
        push(this.reported(candidate));
        continue;
      }
      let addition;
      let digest;
      try {
        ({ addition, digest } = this.additionFor(request, candidate, item));
      } catch (error) {
        if (!(error instanceof ItemRefusal)) throw error;
        push(() => this.refused(candidate, error.message));
        continue;
      }
      // Before each addition: not cancelled, ten seconds left and, on the earlier protocol, the
      // call still running. Only then is the email marked as sending: one that never went out
      // must not look as if it had.
      if (!(await budget.confirm())) {
        stop = budget.stopReason();
        push(notSent);
        continue;
      }
      let unconfirmedBefore;
      try {
        unconfirmedBefore = await requests.markSending(request, candidate, digest, sendId);
      } catch (error) {
        // The request ended before this email was marked, so this call never sent it.
        sendNothingMore(error);
        push(notSent);
        continue;
      }
      if (requests.isSettled(candidate)) {
        push(this.reported(candidate));
        continue;
      }
      if (candidate.submissionDigest !== digest) {
        push(() => this.refused(candidate, SENT_DIFFERENTLY));
        continue;
      }

      const answer = await context.api.add(request.childId, { ...addition, attemptId: candidate.attemptId }, budget, { unconfirmed: unconfirmedBefore });
      let result;
      let toStore;
      if (answer.outcome === 'ended') {
        // Authority was lost or the permission changed: nothing more is sent for this request.
        end(refusalMessage(answer.stop, answer.code, request.childLabel));
        // An earlier request for this email, in this call or a previous one, may have saved it
        // without its answer arriving. The refusal does not settle that, so it stays uncertain.
        result = answer.unconfirmed
          ? { outcome: 'uncertain', saved: answer.unconfirmed.saved, reason: UNCONFIRMED_AT_END }
          : { outcome: 'failed', reason: endedMessage, retryable: false };
        // Nothing was saved: a call running beside this one must not find it still in flight.
        toStore = answer.unconfirmed ? result : { ...result, retryable: true, code: answer.code };
      } else {
        result = this.resultFor(answer);
        toStore = { ...result, code: answer.code };
        if (answer.stop) stop = answer.stop;
      }
      let stored = false;
      try {
        stored = await requests.settle(request, candidate, toStore, sendId);
      } catch (error) {
        // The request ended while the API was answering. The API's answer stands and is reported
        // with everything confirmed before it; nothing more is sent.
        if (!endedMessage || !endedMeanwhile(error)) sendNothingMore(error);
      }
      if (answer.outcome === 'ended') await requests.end(request);
      // Only the call that stores a final outcome reports it as its own. One whose request had
      // ended could not store it, and the API's word on a saved email still stands.
      const mine = { candidateHandle: candidate.handle, ...result };
      const confirmed = toStore.outcome !== 'uncertain' && toStore.retryable !== true;
      push(confirmed && (stored || !requests.isSettled(candidate)) ? mine : () => this.sentWithoutSaving(candidate, mine, sendId));
    }

    if (endedMessage) await requests.readAgain(request);
    else {
      const open = entries.filter(({ result }) => typeof result === 'function').map(({ candidate }) => candidate);
      if (open.length) await requests.readAgain(request, open);
    }
    const results = entries.map(({ result }) => (typeof result === 'function' ? result() : result));
    // Another call finished the list, which ended the request: that is the list done, not an
    // import cut short. What that call added is still told, since its answer may never have arrived.
    if (endedElsewhere && requests.isListSettled(request)) return this.answer(request, list, results, { stop, complete: true });
    const complete = !endedMessage && await requests.readListSettled(request);
    // The request, and with it a skip-once instruction, ends when its list is done.
    if (complete) await requests.end(request);
    return this.answer(request, list, results, { stop, complete, endedMessage });
  }

  /**
   * The answer of a call that sent nothing because the permission had changed before it
   * arrived: each item it carried, as far as the request knows it, and the rest of the list.
   */
  stoppedBeforeSending(request, items, message) {
    const { list } = request;
    const onList = new Set(list.candidateHandles);
    const results = [];
    for (const item of Array.isArray(items) ? items : []) {
      const handle = item?.candidateHandle;
      if (!onList.delete(handle)) continue;
      results.push(this.notSent(request.candidates.get(handle), 'ended'));
    }
    return this.answer(request, list, results, { stop: 'ended', complete: false, endedMessage: message });
  }

  answer(request, list, results, { stop, complete, endedMessage }) {
    const count = outcome => results.filter(result => result.outcome === outcome && !result.alreadyReported).length;
    const summary = { added: count('added'), failed: count('failed'), uncertain: count('uncertain'), notAttempted: count('not_attempted') };
    const earlier = stop === 'ended'
      ? earlierOutcomes(this.context.requests, request, list, results.map(result => result.candidateHandle)) : {};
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
   * another call could not confirm stays uncertain: it may be saved. Once the import has
   * ended, an earlier refusal that could have been tried again is its answer too.
   */
  notSent(candidate, stop) {
    const { requests } = this.context;
    if (requests.isSettled(candidate) || (stop === 'ended' && candidate.status === 'retry')) return this.reported(candidate);
    const unconfirmed = requests.unconfirmed(candidate);
    if (unconfirmed) return this.uncertain(candidate, unconfirmed, stop === 'ended' ? UNCONFIRMED_AT_END : UNCONFIRMED_UNSENT);
    return { candidateHandle: candidate.handle, outcome: 'not_attempted', reason: NOT_ATTEMPTED_REASONS[stop] };
  }

  /**
   * An item refused here, before it was sent. That says nothing about what another call sent:
   * an answer already stored stands, and an email never confirmed may be saved.
   */
  refused(candidate, reason) {
    const { requests } = this.context;
    if (requests.isSettled(candidate)) return this.reported(candidate);
    const unconfirmed = requests.unconfirmed(candidate);
    if (unconfirmed) return this.uncertain(candidate, unconfirmed, `${reason} ${UNCONFIRMED_REFUSED}`);
    return { candidateHandle: candidate.handle, outcome: 'failed', reason, retryable: false };
  }

  /**
   * An item this call sent with no save confirmed: refused, or never answered. `mine` speaks for
   * this call's own send. Another call may have sent the same email since, and what that one
   * confirmed, or could not confirm, is the email's outcome.
   */
  sentWithoutSaving(candidate, mine, sendId) {
    const { requests } = this.context;
    if (requests.isSettled(candidate)) return this.reported(candidate);
    const unconfirmed = requests.unconfirmed(candidate);
    if (mine.outcome === 'uncertain') return unconfirmed?.saved === true ? { ...mine, saved: true } : mine;
    // Still marked as in flight by this call: the request ended before the refusal could be stored.
    const onlyMine = candidate.status === 'sending' && candidate.sendId === sendId;
    return unconfirmed && !onlyMine ? this.uncertain(candidate, unconfirmed, UNCONFIRMED_ELSEWHERE) : mine;
  }

  uncertain(candidate, { saved }, reason) {
    return { candidateHandle: candidate.handle, outcome: 'uncertain', saved, reason };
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
   * The API request for one item, without its attempt ID, and the digest its attempt is frozen
   * with. Refuses an item that differs from the email its handle was checked as, or from what
   * was first sent.
   */
  additionFor(request, candidate, item) {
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
    if (candidate.attemptId && candidate.submissionDigest !== digest) throw new ItemRefusal(SENT_DIFFERENTLY);
    const addition = {
      ...(candidate.exactKey ? { exactKey: candidate.exactKey } : {}),
      permissionVersion: request.permissionVersion,
      arrivedAt: new Date(arrivedAtMs).toISOString(),
      timeZone: request.timeZone,
      senderAddress,
      ...(senderName ? { senderName } : {}),
      subject,
      text: item.text,
      ...(candidate.forwarded ? { forwarded: true } : {})
    };
    return { addition, digest };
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
