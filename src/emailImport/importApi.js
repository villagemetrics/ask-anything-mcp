/**
 * Bounded calls to the two VillageMetrics email import routes, with the retry rules one tool
 * call is allowed. Nothing here logs or returns a sender, subject, text or key.
 *
 *   const api = new EmailImportApi(vmApiClient);
 *   const budget = new CallBudget({ receivedAt: Date.now(), signal });   // 45 seconds from receipt of the tool call
 *   await api.check(childId, [{ exactKey, nearKeys }], budget);
 *   //   -> { outcome: 'checked', statuses: ['new', 'omit', 'unavailable'], permissionVersion }
 *   //   -> { outcome: 'rejected', reason }                 the API refused the input (400/413)
 *   //   -> { outcome: 'unanswered', reason }               no usable answer inside the budget
 *   //   -> { outcome: 'ended', stop, code }                401, 403: the whole request is over
 *   await api.add(childId, { attemptId, permissionVersion, ... }, budget);
 *   //   -> { outcome: 'added', journalEntryId, date, analysis, replay }
 *   //   -> { outcome: 'omit' }
 *   //   -> { outcome: 'failed', reason, retryable }        not saved
 *   //   -> { outcome: 'uncertain', saved, reason }         may be saved: retry with the same attempt
 *   //   -> { outcome: 'ended', stop, code }                401, 403 or a stale permission version
 *   // `stop` on a failed or uncertain result ('saturated', 'deadline', 'cancelled') tells the
 *   // caller to send nothing more in this tool call.
 *
 * Each API request times out at the smaller of 25 seconds and the time left. A transient
 * failure (a timeout, no reply, a 429 or a retryable 5xx other than EMAIL_IMPORT_BUSY) is
 * retried at most twice; EMAIL_IMPORT_BUSY has its own budget of three. No request or wait
 * starts with fewer than 10 seconds left, and none after the host cancels the call.
 */

import { createLogger } from '../utils/logger.js';

const logger = createLogger('EmailImportApi');

export const LIMITS = Object.freeze({
  CALL_DEADLINE_MS: 45000,
  REQUEST_TIMEOUT_MS: 25000,
  MIN_REMAINING_MS: 10000,
  TRANSIENT_WAITS_MS: Object.freeze([1000, 2000]),
  BUSY_WAITS_MS: Object.freeze([1000, 2000, 4000])
});

/** The time one tool call has left, measured from when the call was received. */
export class CallBudget {
  constructor({ receivedAt, signal, now = Date.now } = {}) {
    this.now = now;
    this.deadlineAt = (receivedAt ?? now()) + LIMITS.CALL_DEADLINE_MS;
    this.signal = signal;
  }

  get cancelled() {
    return this.signal?.aborted === true;
  }

  remaining() {
    return this.deadlineAt - this.now();
  }

  /** Whether a new request, or a wait of `afterWaitMs` followed by one, may still start. */
  canStart(afterWaitMs = 0) {
    return !this.cancelled && this.remaining() - afterWaitMs >= LIMITS.MIN_REMAINING_MS;
  }

  requestTimeout() {
    return Math.max(1, Math.min(LIMITS.REQUEST_TIMEOUT_MS, this.remaining()));
  }

  /** Why nothing more can start: the host cancelled, or the deadline is near. */
  stopReason() {
    return this.cancelled ? 'cancelled' : 'deadline';
  }
}

function defaultSleep(ms, signal) {
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

const checkPath = childId => `/v1/children/${childId}/journal/email-imports/check`;
const addPath = childId => `/v1/children/${childId}/journal/email-imports`;

export class EmailImportApi {
  /**
   * @param {VMApiClient} apiClient
   * @param {Object} [timing] - sleep(ms, signal) and random(), replaceable so tests need not wait
   */
  constructor(apiClient, { sleep = defaultSleep, random = Math.random } = {}) {
    this.apiClient = apiClient;
    this.sleep = sleep;
    this.random = random;
  }

  /** One request. Any HTTP answer resolves; `null` means none came (a timeout, a dropped connection, a cancellation). */
  async send(path, body, budget) {
    try {
      return await this.apiClient.postEmailImport(path, body, { timeout: budget.requestTimeout(), signal: budget.signal });
    } catch (error) {
      logger.debug({ event: 'email_import.no_reply', errorCode: error.code }, 'Email import request got no reply');
      return null;
    }
  }

  /** A wait between half and all of its base value. */
  jittered(baseMs) {
    return Math.round(baseMs * (0.5 + this.random() * 0.5));
  }

  // ---------------------------------------------------------------- check

  async check(childId, candidates, budget) {
    let retries = 0;
    for (;;) {
      if (!budget.canStart()) return this.logged('check', { outcome: 'unanswered', reason: budget.stopReason(), retries });
      const response = await this.send(checkPath(childId), { candidates }, budget);
      const status = response?.status;
      if (status === 200) {
        const results = Array.isArray(response.data?.results) ? response.data.results : [];
        return this.logged('check', {
          outcome: 'checked', statuses: candidates.map((candidate, index) => results[index]?.status),
          permissionVersion: response.data?.permissionVersion, retries
        });
      }
      if (status === 401) return this.logged('check', { outcome: 'ended', stop: 'unauthorized', retries });
      if (status === 403) return this.logged('check', { outcome: 'ended', stop: 'refused', code: response.data?.code, retries });
      if (status && status < 500 && status !== 429) {
        return this.logged('check', { outcome: 'rejected', reason: response.data?.error || `VillageMetrics refused the check (${status})`, retries });
      }
      const waitMs = this.jittered(LIMITS.TRANSIENT_WAITS_MS[retries] ?? 0);
      if (retries >= LIMITS.TRANSIENT_WAITS_MS.length || !budget.canStart(waitMs)) {
        const reason = retries >= LIMITS.TRANSIENT_WAITS_MS.length ? 'unavailable' : budget.stopReason();
        return this.logged('check', { outcome: 'unanswered', reason, retries });
      }
      await this.sleep(waitMs, budget.signal);
      retries += 1;
    }
  }

  // ---------------------------------------------------------------- add

  async add(childId, addition, budget) {
    let transientRetries = 0;
    let busyRetries = 0;
    // An earlier request of this attempt may have saved the email without its answer arriving.
    let sawUncertain = false;
    let sawSaved = false;
    const counts = () => ({ retries: transientRetries, busyRetries });
    const unsettled = (reason, stop) => this.logged('add', sawUncertain
      ? { outcome: 'uncertain', saved: sawSaved ? true : 'unknown', reason: sawSaved ? REASONS.savedAwaitingProcessing : REASONS.noAnswer, ...(stop ? { stop } : {}), ...counts() }
      : { outcome: 'failed', reason, retryable: true, ...(stop ? { stop } : {}), ...counts() });

    for (;;) {
      const response = await this.send(addPath(childId), addition, budget);
      const status = response?.status;
      const data = response?.data || {};

      if ((status === 201 || status === 200) && data.status === 'added') {
        return this.logged('add', {
          outcome: 'added', journalEntryId: data.journalEntryId, date: data.date, analysis: data.analysis,
          replay: status === 200, ...counts()
        });
      }
      if (status === 200 && data.status === 'omit') return this.logged('add', { outcome: 'omit', ...counts() });
      if (status === 401) return this.logged('add', { outcome: 'ended', stop: 'unauthorized', ...counts() });
      if (status === 403) return this.logged('add', { outcome: 'ended', stop: 'refused', code: data.code, ...counts() });
      if (status === 409 && data.code === 'MCP_PERMISSION_STALE') return this.logged('add', { outcome: 'ended', stop: 'stale', code: data.code, ...counts() });
      if (status && status < 500 && status !== 429) {
        // Invalid input, too large, or an attempt reused with different content: never retried.
        return this.logged('add', {
          outcome: 'failed', retryable: false, code: data.code,
          reason: data.error || `VillageMetrics refused this email (${status})`, ...counts()
        });
      }

      if (status === 503 && data.code === 'EMAIL_IMPORT_BUSY') {
        // Refused before any write: another copy of this email is being saved right now.
        const waitMs = this.jittered(LIMITS.BUSY_WAITS_MS[busyRetries] ?? 0);
        if (busyRetries >= LIMITS.BUSY_WAITS_MS.length || !budget.canStart(waitMs)) {
          return unsettled(REASONS.busy, budget.canStart() ? undefined : budget.stopReason());
        }
        await this.sleep(waitMs, budget.signal);
        // Cancelled while waiting: nothing was sent, so this is still a refusal before any write.
        if (budget.cancelled) return unsettled(REASONS.busy, 'cancelled');
        busyRetries += 1;
        continue;
      }

      // Transient: no reply, 429, or a 5xx. Only an explicit `saved: false` rules out a save.
      const saturated = status === 429 && data.code === 'EMAIL_IMPORT_SATURATED';
      if (data.saved === true) sawSaved = true;
      if (!status || data.saved !== false) sawUncertain = true;
      const retryAfterMs = Number(response?.headers?.['retry-after']) * 1000;
      const waitMs = saturated && Number.isFinite(retryAfterMs) && retryAfterMs > 0
        ? retryAfterMs
        : this.jittered(LIMITS.TRANSIENT_WAITS_MS[transientRetries] ?? 0);
      if (transientRetries >= LIMITS.TRANSIENT_WAITS_MS.length || !budget.canStart(waitMs)) {
        const outOfTime = transientRetries < LIMITS.TRANSIENT_WAITS_MS.length;
        // Saturation is child-wide, so the caller sends nothing more in this call.
        const stop = saturated ? 'saturated' : (outOfTime ? budget.stopReason() : undefined);
        return unsettled(saturated ? REASONS.saturated : REASONS.unavailable, stop);
      }
      await this.sleep(waitMs, budget.signal);
      if (budget.cancelled) return unsettled(saturated ? REASONS.saturated : REASONS.unavailable, 'cancelled');
      transientRetries += 1;
    }
  }

  /** Record an operation's outcome and retry counts, never its content. */
  logged(operation, result) {
    logger.debug({
      event: `email_import.${operation}`, outcome: result.outcome, stop: result.stop, code: result.code,
      retries: result.retries, busyRetries: result.busyRetries
    }, 'Email import API call finished');
    return result;
  }
}

const REASONS = Object.freeze({
  busy: 'Another import of this email is in progress. Try this email again in a moment.',
  saturated: 'VillageMetrics is busy saving other imports for this child. Try again in a few minutes.',
  unavailable: 'VillageMetrics could not save this email right now. It was not saved; try it again.',
  noAnswer: 'VillageMetrics did not confirm whether this email was saved. Try it again: an email already saved is never added twice.',
  savedAwaitingProcessing: 'This email was saved, but its processing has not started yet. Try it again to finish.'
});

/** What to tell the parent when VillageMetrics refuses the import outright. */
export function refusalMessage(stop, code, childLabel) {
  if (stop === 'unauthorized') {
    return 'Your VillageMetrics token is no longer valid. Generate a new one in the VillageMetrics app under AI Tool Access, ' +
      'update this AI tool\'s configuration and ask again.';
  }
  if (stop === 'stale') {
    return 'Your AI Tool Access settings changed while emails were being added, so the remaining emails were not sent. ' +
      'Start the import again: emails already added are not added twice.';
  }
  switch (code) {
    case 'MCP_CHANGES_DISABLED':
      return 'Turn on Let AI tools make changes in AI Tool Access.';
    case 'MCP_CHILD_ACCESS_DENIED':
      return `Only a parent or guardian of ${childLabel} can import email for them.`;
    case 'MCP_READ_ONLY_ACCESS':
      return 'VillageMetrics email import isn\'t available right now.';
    default:
      return `VillageMetrics denied access to email import (${code || 'no reason given'}).`;
  }
}
