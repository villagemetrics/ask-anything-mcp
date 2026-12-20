/**
 * The email import requests in progress, held in this process's memory only. One request
 * per session; a new one replaces it. Every handle is bound to the session and credential
 * that started the request and to the child selected then, so a handle from another
 * session, another token or an earlier request resolves to nothing.
 *
 *   const requests = new EmailImportRequests();
 *   const request = requests.begin(session, credentialFingerprint, { childId, childLabel, ... });
 *   requests.resolve(request.handle, session, credentialFingerprint);          // the live request, or throws
 *   requests.resolveList(listHandle, session, credentialFingerprint);          // { request, list }, or throws
 *   requests.end(request);                                                     // finished, refused or abandoned
 *
 * A request holds its child, sources, frozen time and zone, review mode, the parent and
 * guardian addresses it returned, its checked candidates and its fixed review list. Nothing
 * here is written to disk or logged, and a restart forgets all of it.
 */

import { randomUUID } from 'node:crypto';

/** A refusal whose message is safe to show: it names no email content. */
export class ImportStateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImportStateError';
  }
}

const START_AGAIN = 'Call begin_email_import again, search and check the emails again, and ask the parent again before adding anything.';

/**
 * Whether two checked emails are one original: the same Message-ID key, or a near key inside
 * the other's five-minute window. This is the rule the API matches repeats by.
 */
export function isSameOriginal(a, b) {
  return (!!a.exactKey && a.exactKey === b.exactKey) || a.nearKeys.includes(b.nearKey) || b.nearKeys.includes(a.nearKey);
}

const newHandle = prefix => `${prefix}_${randomUUID()}`;

export class EmailImportRequests {
  constructor() {
    this.bySession = new Map();
  }

  /** Start a request for this session, replacing (and expiring) any earlier one. */
  begin(session, credential, fields) {
    const request = {
      handle: newHandle('import_request'),
      sessionId: session.sessionId,
      credential,
      ...fields,
      candidates: new Map(),
      // Every ref the assistant has sent, with how often it came back unchecked.
      refs: new Map(),
      discoveryClosed: false,
      list: null
    };
    this.bySession.set(session.sessionId, request);
    return request;
  }

  end(request) {
    if (this.bySession.get(request.sessionId) === request) this.bySession.delete(request.sessionId);
  }

  /** Expire whatever request this session has: the parent has moved on to another one. */
  abandon(session) {
    this.bySession.delete(session.sessionId);
  }

  /** The live request for this handle, or a refusal explaining that it has expired. */
  resolve(requestHandle, session, credential) {
    const request = this.bySession.get(session.sessionId);
    if (!request || request.handle !== requestHandle || request.credential !== credential) {
      throw new ImportStateError(`This import request is no longer active. ${START_AGAIN}`);
    }
    if (session.selectedChildId !== request.childId) {
      this.end(request);
      throw new ImportStateError(`The selected child changed, so this import request has ended. ${START_AGAIN}`);
    }
    return request;
  }

  resolveList(listHandle, session, credential) {
    const request = this.bySession.get(session.sessionId);
    if (!request || !request.list || request.list.handle !== listHandle || request.credential !== credential) {
      throw new ImportStateError(`This review list is no longer active. ${START_AGAIN}`);
    }
    this.resolve(request.handle, session, credential);
    return { request, list: request.list };
  }

  // ---------------------------------------------------------------- candidates

  /** A checked original that came back new, bound to the values it was checked with. */
  addCandidate(request, fields) {
    const candidate = { handle: newHandle('email'), superseded: false, submission: null, ...fields };
    request.candidates.set(candidate.handle, candidate);
    return candidate;
  }

  /** The candidate already held for the same original as `checked`, if any, other than `except`. */
  findSameOriginal(request, checked, except = null) {
    for (const candidate of request.candidates.values()) {
      if (candidate !== except && !candidate.superseded && isSameOriginal(candidate, checked)) return candidate;
    }
    return null;
  }

  // ---------------------------------------------------------------- the review list

  /**
   * Fix the ordered set of candidates put to the parent, and close discovery. A list that
   * has already been submitted cannot be replaced.
   */
  freezeList(request, candidateHandles) {
    if (request.list?.decision) {
      throw new ImportStateError('Emails from this list were already sent, so the list cannot change. ' +
        'To add other emails, call begin_email_import again.');
    }
    if (!Array.isArray(candidateHandles) || candidateHandles.length === 0) {
      throw new ImportStateError('A review list needs at least one checked email. With nothing new there is nothing to approve.');
    }
    if (new Set(candidateHandles).size !== candidateHandles.length) {
      throw new ImportStateError('The same email is on the list twice.');
    }
    for (const handle of candidateHandles) {
      const candidate = request.candidates.get(handle);
      if (!candidate) {
        throw new ImportStateError('The list names an email that check_email_imports did not return as new for this request.');
      }
      if (candidate.superseded) {
        throw new ImportStateError('The list names a handle that a later check replaced. Use the handle from the latest check of that email.');
      }
    }
    request.discoveryClosed = true;
    request.list = {
      handle: newHandle('review_list'),
      candidateHandles: [...candidateHandles],
      requiredDecision: request.reviewMode === 'skipOnce' ? 'skipOnce' : 'approvedList',
      decision: null
    };
    return request.list;
  }

  /** True once every email on the list has an outcome that cannot change. */
  isListSettled(request) {
    return request.list.candidateHandles.every(handle => request.candidates.get(handle).submission?.settled === true);
  }
}
