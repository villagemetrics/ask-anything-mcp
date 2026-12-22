import { assertToolAllowed } from '../../lib/toolAccess.js';
import { createLogger } from '../../utils/logger.js';
import * as identity from '../identity.js';
import { refusalMessage } from '../importApi.js';
import { ImportStateError, isSameOriginal, sha256 } from '../importRequests.js';
import { answerWhenStopped, liveRequest, startingOverWhenBusy, valuesDigestOf } from '../liveRequest.js';
import { MAX_AGE_MS, PeriodError, resolveArrivalInstant } from '../searchPeriod.js';
import { loadWorkflowRules } from '../workflowRules.js';

const logger = createLogger('CheckEmailImportsTool');

const MAX_ITEMS = 25;
const MAX_REF = 999999;
// An item may come back unchecked three times in all: once, then resent at most twice more.
const MAX_UNCHECKED = 3;
// One mailbox address, as the API accepts it on an addition.
const MAILBOX = /^[^\s<>(),;:"\\[\]@]+@[^\s<>(),;:"\\[\]@]+$/u;

const UNCHECKED_REASONS = Object.freeze({
  deadline: 'There was not enough time to check this email in this call.',
  cancelled: 'The call was cancelled before this email was checked.',
  unavailable: 'VillageMetrics could not check this email right now.',
  ended: 'The import request ended before this email was checked.'
});

/** Why one item cannot be checked as sent. The message names no email content. */
class ItemFailure extends Error {}

/**
 * Checks found emails against the child's import history. Only keys computed here cross to
 * the API, and only keys and a digest are stored: the sender, subject and arrival time are
 * held in memory for this call alone. An email that comes back new gets a candidate handle
 * bound to the values it was checked with; nothing unchecked ever gets a handle.
 */
export class CheckEmailImportsTool {
  constructor(context) {
    this.context = context;
  }

  static get definition() {
    return {
      name: 'check_email_imports',
      description: loadWorkflowRules().descriptionFor('check_email_imports'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          requestHandle: { type: 'string', description: 'The requestHandle from begin_email_import.' },
          items: {
            type: 'array', minItems: 1, maxItems: MAX_ITEMS,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                ref: { type: 'integer', minimum: 1, maximum: MAX_REF, description: 'Your own number for this email, unique in this request: 1, 2, 3 and so on. Never text.' },
                senderAddress: { type: 'string', description: 'The sender\'s email address alone, without a display name.' },
                subject: { type: 'string', description: 'The subject as received. Empty if there is none.' },
                arrivedAt: { type: 'string', description: 'Mailbox arrival time as a UTC instant, e.g. 2026-12-01T15:04:31Z. For a forward: the original\'s sent time from the forwarded block, without an offset if the block shows none.' },
                internetMessageId: { type: 'string', description: 'The Message-ID header, only when your mail connection shows it. Never for a forward.' },
                forwarded: { type: 'boolean', description: 'True for a report forwarded by one of the child\'s parents or guardians.' },
                forwardedFrom: { type: 'string', description: 'For a forward: the forward\'s own From address.' }
              },
              required: ['ref', 'senderAddress', 'arrivedAt']
            }
          }
        },
        required: ['requestHandle', 'items']
      }
    };
  }

  async execute(args, session, call) {
    assertToolAllowed(this.context.allowedTools, this.constructor.definition.name);
    return startingOverWhenBusy(() => this.run(args, session, call));
  }

  async run(args, session, call) {
    const { context } = this;
    const { requestHandle, items } = args || {};
    let request;
    try {
      request = await liveRequest(context, session, () => context.requests.resolve(requestHandle, session));
    } catch (error) {
      return answerWhenStopped(context, error);
    }
    if (request.discoveryClosed) {
      throw new ImportStateError('The list for this request is already fixed, so no more emails can be checked. To look for other emails, call begin_email_import again.');
    }
    if (!Array.isArray(items) || items.length < 1 || items.length > MAX_ITEMS) throw new Error(`items must hold 1 to ${MAX_ITEMS} emails`);
    const refs = items.map(item => item?.ref);
    if (refs.some(ref => !Number.isInteger(ref) || ref < 1 || ref > MAX_REF) || new Set(refs).size !== refs.length) {
      throw new Error('Every item needs its own ref: a whole number, unique in this call');
    }
    const budget = context.budgetFor(call);

    const results = new Array(items.length);
    // What this call adds to the stored request, written once after the API has answered.
    const changes = { candidates: [], superseded: [], unchecked: [] };
    // Items to send, in sending order: directly received copies before forwards, so a received copy is the one kept.
    const queue = [];
    const order = items.map((item, index) => index).sort((a, b) => Number(items[a].forwarded === true) - Number(items[b].forwarded === true));
    for (const index of order) {
      const item = items[index];
      let checked;
      try {
        checked = this.describe(request, item);
      } catch (error) {
        if (!(error instanceof ItemFailure)) throw error;
        results[index] = { ref: item.ref, status: 'failed', reason: error.message };
        continue;
      }
      const known = request.refs.get(item.ref)?.candidate;
      if (known && !known.superseded && this.sameValues(known, checked)) {
        results[index] = { ref: item.ref, status: 'new', candidateHandle: known.handle };
        continue;
      }
      // The same ref sent again with corrected values is that email checked afresh, not a second copy of itself.
      const corrected = known && !known.superseded ? known : null;
      const held = context.requests.findSameOriginal(request, checked, corrected);
      const replacesForward = held && held.forwarded && !checked.forwarded;
      if (held && !replacesForward) {
        // A second copy of an email already held in this request.
        results[index] = { ref: item.ref, status: 'omit' };
        continue;
      }
      const queued = queue.find(entry => isSameOriginal(entry.checked, checked));
      if (queued) {
        queued.duplicates.push(index);
        continue;
      }
      queue.push({ index, checked, duplicates: [], supersedes: [replacesForward ? held : null, corrected].filter(Boolean) });
    }

    let ended;
    if (queue.length > 0) {
      let answer = await context.api.check(request.childId,
        queue.map(({ checked }) => ({ ...(checked.exactKey ? { exactKey: checked.exactKey } : {}), nearKeys: checked.nearKeys })), budget);
      // The permission changed since this request began: what it found is not approved under the new one.
      if (answer.outcome === 'checked' && answer.permissionVersion !== request.permissionVersion) answer = { outcome: 'ended', stop: 'stale' };
      if (answer.outcome === 'ended') {
        await context.requests.end(request);
        ended = refusalMessage(answer.stop, answer.code, request.childLabel);
      }
      queue.forEach((entry, position) => {
        const ref = items[entry.index].ref;
        const result = this.settle(request, entry, ref, answer, position, changes);
        results[entry.index] = result;
        // A second copy in the same call shares its original's fate, and is never itself new.
        for (const duplicate of entry.duplicates) {
          const copy = { ...result, ref: items[duplicate].ref };
          if (result.status === 'new') results[duplicate] = { ref: copy.ref, status: 'omit' };
          else results[duplicate] = result.status === 'unchecked' && !ended ? this.withResendLimit(request, copy, changes) : copy;
        }
      });
      if (!ended) await context.requests.recordChecks(request, changes);
    }

    const counts = results.reduce((tally, result) => ({ ...tally, [result.status]: (tally[result.status] || 0) + 1 }), {});
    logger.info({ event: 'email_import.checked', counts, ended: !!ended }, 'Email import check finished');
    return {
      results,
      complete: results.every(result => result.status === 'new' || result.status === 'omit'),
      ...(ended ? { ended: true, message: ended } : {})
    };
  }

  /** The identity of one item, or an ItemFailure saying why it cannot be checked as sent. */
  describe(request, item) {
    const forwarded = item.forwarded === true;
    const senderAddress = typeof item.senderAddress === 'string' ? item.senderAddress.trim() : '';
    if (!senderAddress) throw new ItemFailure('The sender\'s email address is missing.');
    if (!MAILBOX.test(senderAddress)) throw new ItemFailure('senderAddress must be one email address alone, without a display name.');
    if (item.subject !== undefined && typeof item.subject !== 'string') throw new ItemFailure('subject must be text.');
    const subject = item.subject ?? '';

    if (forwarded) {
      const forwardedFrom = typeof item.forwardedFrom === 'string' ? identity.normalizeSenderAddress(item.forwardedFrom) : '';
      if (!request.parentAddressDigests.has(sha256(forwardedFrom))) {
        throw new ItemFailure('This was not forwarded from the email address on the VillageMetrics account of one of the child\'s parents or guardians, so it cannot be imported as a forward.');
      }
    }

    let arrivedAt;
    try {
      arrivedAt = resolveArrivalInstant(item.arrivedAt, { timeZone: request.timeZone, allowLocal: forwarded });
    } catch (error) {
      if (!(error instanceof PeriodError)) throw error;
      throw new ItemFailure(`This email cannot be placed in time: ${error.message}.`);
    }
    if (arrivedAt.getTime() < request.requestInstant.getTime() - MAX_AGE_MS) {
      throw new ItemFailure('This email is more than a year old, and the journal takes no email older than a year.');
    }

    // A forward's own Message-ID is not the original's, so a forward has a near key only.
    const messageId = !forwarded && typeof item.internetMessageId === 'string' ? identity.normalizeMessageId(item.internetMessageId) : '';
    const nearKeys = identity.windowNearKeys(request.childId, senderAddress, subject, arrivedAt);
    return {
      valuesDigest: valuesDigestOf({ senderAddress, subject, arrivedAtMs: arrivedAt.getTime(), forwarded }), forwarded,
      ...(messageId ? { exactKey: identity.exactKey(request.childId, messageId) } : {}),
      nearKeys, nearKey: nearKeys[2]
    };
  }

  sameValues(candidate, checked) {
    return candidate.valuesDigest === checked.valuesDigest && candidate.exactKey === checked.exactKey;
  }

  /** One sent item's result from the API's answer. */
  settle(request, entry, ref, answer, position, changes) {
    if (answer.outcome === 'rejected') return { ref, status: 'failed', reason: `VillageMetrics could not check this email as sent: ${answer.reason}` };
    if (answer.outcome === 'checked') {
      const status = answer.statuses[position];
      if (status === 'omit') return { ref, status: 'omit' };
      if (status === 'new') {
        const candidate = this.context.requests.newCandidate(request, { ...entry.checked, ref });
        changes.candidates.push(candidate);
        // The earlier handles stop working: a replaced forward's, and this ref's own from before a correction.
        changes.superseded.push(...entry.supersedes);
        const replacedForward = entry.supersedes.find(earlier => earlier.ref !== ref);
        return { ref, status: 'new', candidateHandle: candidate.handle, ...(replacedForward ? { supersededRef: replacedForward.ref } : {}) };
      }
    }
    // Unavailable, missing from the answer, or no answer at all.
    if (answer.outcome === 'ended') return { ref, status: 'unchecked', reason: UNCHECKED_REASONS.ended, mayResend: false };
    const why = answer.outcome === 'unanswered' ? answer.reason : 'unavailable';
    return this.withResendLimit(request, { ref, status: 'unchecked', reason: UNCHECKED_REASONS[why] || UNCHECKED_REASONS.unavailable }, changes);
  }

  /** Count an unchecked answer against its ref: the assistant resends an item at most twice. */
  withResendLimit(request, result, changes) {
    const uncheckedCount = (request.refs.get(result.ref)?.uncheckedCount || 0) + 1;
    changes.unchecked.push(result.ref);
    return { ...result, mayResend: uncheckedCount < MAX_UNCHECKED };
  }
}
