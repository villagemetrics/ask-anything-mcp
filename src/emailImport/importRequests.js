/**
 * The email import requests in progress, kept in stored rows so that any invocation of the
 * hosted tools can carry on a request another one started (remote AI access technical design,
 * "What changes in each tool" and the assistant_tool_state data model).
 *
 * One request is live per approval: it belongs to the approval's selected child, and a new
 * request, a changed selection or two hours without use ends it. Handles resolve only under
 * the approval that made them. Nothing stored here is email content: a candidate keeps its
 * fingerprints and a digest of the values it was checked with, parents' addresses are kept
 * as digests, and an outcome is kept as codes.
 *
 *   const requests = new ImportRequests({ rows, connectionId, now });
 *   const request = await requests.begin(childId, { permissionVersion, reviewMode, ... });
 *   const live = await requests.resolve(request.handle, session);        // or throws ImportStateError
 *   const { request, list } = await requests.resolveList(listHandle, session);
 *   await requests.recordChecks(request, { candidates, superseded, unchecked });
 *   const list = await requests.freezeList(request, candidateHandles);
 *   await requests.freezeDecision(request, 'approvedList');
 *   await requests.markSending(request, candidate, digest, sendId);      // just before it is sent; the attempt ID is then on the candidate
 *   await requests.settle(request, candidate, result, sendId);           // false if another call's outcome or send stands instead
 *   await requests.readAgain(request);                                   // what calls running beside this one have stored since
 *   await requests.end(request);
 *
 * `rows` is the storage boundary (hosted/src/importRows.js in the hosted function):
 *   rows.readSelection(connectionId, childId)        -> { selectionRevision, activeRequestId, isTestData } | null
 *   rows.readRequest(connectionId, childId, prefix)  -> Map of item suffix -> row, every row whose suffix begins with prefix
 *   rows.write(connectionId, childId, selection, ops) -> { ok: true } | { failed: 'selection' } | { failed: opIndex }
 *     selection: { selectionRevision, activeRequestId?, setActiveRequestId? }
 *     ops: { suffix, put: {...}, ifAbsent: true } or { suffix, set: {...}, where: { field: value | null } }
 *     (a null in `where` requires the field to be absent)
 * Every write requires the child's guard and the same live selection on both selection rows,
 * so a deleted child, a changed selection or a newer request refuses it.
 */

import { createHash, randomUUID } from 'node:crypto';

/** A refusal whose message is safe to show: it names no email content. */
export class ImportStateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImportStateError';
  }
}

/** Another call advanced the request between this call's read and its write: nothing is wrong, the call starts over. */
export class ImportBusyError extends ImportStateError {}

const START_AGAIN = 'Call begin_email_import again, search and check the emails again, and ask the parent again before adding anything.';
const NOT_ACTIVE = `This import request is no longer active. ${START_AGAIN}`;
const BUSY = 'Another call for this import request was in progress at the same moment. Send this call again.';

/** An import request nobody has used for this long is over. */
export const REQUEST_IDLE_MS = 2 * 60 * 60 * 1000;
/** The most emails one review list holds, so the whole list always fits in one request. */
export const MAX_LIST_SIZE = 2000;
// Rows are kept in storage this long past their last extension, and extended when this little is left.
const STORAGE_SECONDS = 24 * 60 * 60;
const EXTEND_BELOW_SECONDS = 3 * 60 * 60;
const TOUCH_AFTER_MS = 5 * 60 * 1000;
const LIST_PAGE_SIZE = 500;
// A write carries the guard, both selection rows and the request row besides its own rows.
const MAX_OPS_PER_WRITE = 90;
const SCHEMA_VERSION = 1;
// The most still-open emails of a list that are read again to see whether calls sent together finished it.
const MAX_OPEN_TO_READ_AGAIN = 50;

const HANDLE = /^(import_request|email|review_list)_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const idOf = (handle, prefix) => {
  const match = typeof handle === 'string' ? HANDLE.exec(handle) : null;
  return match && match[1] === prefix ? match[2] : null;
};

export const sha256 = value => createHash('sha256').update(value).digest('hex');

/**
 * Whether two checked emails are one original: the same Message-ID key, or a near key inside
 * the other's five-minute window. This is the rule the API matches repeats by.
 */
export function isSameOriginal(a, b) {
  return (!!a.exactKey && a.exactKey === b.exactKey) || a.nearKeys.includes(b.nearKey) || b.nearKeys.includes(a.nearKey);
}

/** Outcomes that cannot change: reported once, then returned as already reported. */
const SETTLED = new Set(['added', 'omit', 'failed']);

export class ImportRequests {
  constructor({ rows, connectionId, now = () => new Date() }) {
    this.rows = rows;
    this.connectionId = connectionId;
    this.now = now;
  }

  nowSeconds() {
    return Math.floor(this.now().getTime() / 1000);
  }

  // ---------------------------------------------------------------- reading

  /**
   * Start a request for the child the approval has just selected, replacing any earlier one.
   * @param {Object} fields - permissionVersion, reviewMode, requestInstant, timeZone,
   *   receivedFrom, receivedThrough and parentAddresses (normalized addresses)
   */
  async begin(childId, fields) {
    const selection = await this.rows.readSelection(this.connectionId, childId);
    if (!selection) throw new ImportStateError('The child could not be selected for this import. Call begin_email_import again.');
    const id = randomUUID();
    const storageExpiresAt = this.nowSeconds() + STORAGE_SECONDS;
    const row = {
      schemaVersion: SCHEMA_VERSION,
      selectionRevision: selection.selectionRevision,
      permissionVersion: fields.permissionVersion,
      reviewMode: fields.reviewMode,
      requestedAt: fields.requestInstant.toISOString(),
      receivedFrom: fields.receivedFrom,
      receivedThrough: fields.receivedThrough,
      timeZone: fields.timeZone,
      parentAddressDigests: [...fields.parentAddresses].map(sha256),
      revision: 1,
      discoveryClosed: false,
      lastUsedAt: this.now().toISOString(),
      expiresAt: storageExpiresAt,
      ...(selection.isTestData ? { isTestData: true } : {})
    };
    const outcome = await this.rows.write(this.connectionId, childId,
      { selectionRevision: selection.selectionRevision, setActiveRequestId: id },
      [{ suffix: `import#${id}`, put: row, ifAbsent: true }]);
    if (outcome.failed !== undefined) throw new ImportStateError('The selected child changed while the import was starting. Call begin_email_import again.');
    return this.hydrate(childId, id, new Map([[`import#${id}`, row]]));
  }

  /** The live request for this handle under this approval's selected child, or a refusal saying it has ended. */
  async resolve(requestHandle, session) {
    const id = idOf(requestHandle, 'import_request');
    const request = id ? await this.load(session.selectedChildId, id) : null;
    if (!request) throw new ImportStateError(NOT_ACTIVE);
    return request;
  }

  async resolveList(listHandle, session) {
    const listId = idOf(listHandle, 'review_list');
    const selection = listId && session.selectedChildId
      ? await this.rows.readSelection(this.connectionId, session.selectedChildId) : null;
    const request = selection?.activeRequestId ? await this.load(session.selectedChildId, selection.activeRequestId, selection) : null;
    if (!request || request.list?.id !== listId) throw new ImportStateError(`This review list is no longer active. ${START_AGAIN}`);
    return { request, list: request.list };
  }

  /** The stored request, if it is the selected child's live one and has been used in the last two hours. */
  async load(childId, id, knownSelection) {
    if (!childId) return null;
    const selection = knownSelection || await this.rows.readSelection(this.connectionId, childId);
    if (!selection || selection.activeRequestId !== id) return null;
    const stored = await this.rows.readRequest(this.connectionId, childId, `import#${id}`);
    const row = stored.get(`import#${id}`);
    if (!row) return null;
    if (row.schemaVersion !== SCHEMA_VERSION) throw new Error('The import request has an unsupported schema version');
    // A switch ends the request even if the parent switched back; validity is never read from storage expiry alone.
    if (row.selectionRevision !== selection.selectionRevision) return null;
    const now = this.now().getTime();
    if (Date.parse(row.lastUsedAt) + REQUEST_IDLE_MS <= now || row.expiresAt * 1000 <= now) return null;
    const request = this.hydrate(childId, id, stored);
    if (!request) return null;
    if (row.expiresAt - this.nowSeconds() < EXTEND_BELOW_SECONDS) await this.extendStorage(request, stored);
    // Using a request keeps it alive; a call that stores nothing else still records the use.
    else if (now - Date.parse(row.lastUsedAt) > TOUCH_AFTER_MS) await this.write(request, null);
    return request;
  }

  hydrate(childId, id, stored) {
    const prefix = `import#${id}`;
    const row = stored.get(prefix);
    const request = {
      id, handle: `import_request_${id}`, childId,
      selectionRevision: row.selectionRevision,
      permissionVersion: row.permissionVersion,
      reviewMode: row.reviewMode,
      requestInstant: new Date(row.requestedAt),
      timeZone: row.timeZone,
      parentAddressDigests: new Set(row.parentAddressDigests),
      revision: row.revision,
      discoveryClosed: row.discoveryClosed === true,
      storageExpiresAt: row.expiresAt,
      isTestData: row.isTestData === true,
      candidates: new Map(),
      refs: new Map(),
      list: null
    };
    const byId = new Map();
    for (const [suffix, item] of stored) {
      if (suffix.startsWith(`${prefix}#c#`)) {
        const candidateId = suffix.slice(prefix.length + 3);
        const candidate = { ...item, id: candidateId, handle: `email_${candidateId}`, nearKey: item.nearKeys[2] };
        byId.set(candidateId, candidate);
        request.candidates.set(candidate.handle, candidate);
      } else if (suffix.startsWith(`${prefix}#ref#`)) {
        request.refs.set(Number(suffix.slice(prefix.length + 5)), { uncheckedCount: item.uncheckedCount || 0, candidateId: item.candidateId });
      }
    }
    for (const entry of request.refs.values()) entry.candidate = entry.candidateId ? byId.get(entry.candidateId) : undefined;
    if (row.currentListId) {
      const candidateIds = [];
      for (let page = 0; page < row.listPages; page++) {
        const stagedPage = stored.get(`${prefix}#list#${row.currentListId}#${page}`);
        // A list with a page missing cannot be trusted: the request needs a fresh review.
        if (!stagedPage) return null;
        candidateIds.push(...stagedPage.candidateIds);
      }
      request.list = {
        id: row.currentListId, handle: `review_list_${row.currentListId}`,
        candidateHandles: candidateIds.map(candidateId => `email_${candidateId}`),
        requiredDecision: row.reviewMode === 'skipOnce' ? 'skipOnce' : 'approvedList',
        decision: row.decision || null
      };
    }
    return request;
  }

  // ---------------------------------------------------------------- writing

  /**
   * One conditional write for this request. Throws when the request is no longer the live
   * one; resolves with the index of an op whose own condition failed, or -1 when all applied.
   */
  async write(request, requestChange, ops = [], requestWhere = {}) {
    const structural = requestChange && Object.keys(requestChange).length > 0;
    const requestOp = {
      suffix: `import#${request.id}`,
      set: { ...(requestChange || {}), lastUsedAt: this.now().toISOString(), ...(structural ? { revision: request.revision + 1 } : {}) },
      // An advance of the request is conditioned on the revision this call read.
      where: { ...(structural ? { revision: request.revision } : { schemaVersion: SCHEMA_VERSION }), ...requestWhere }
    };
    const outcome = await this.rows.write(this.connectionId, request.childId,
      { selectionRevision: request.selectionRevision, activeRequestId: request.id },
      [requestOp, ...ops.map(op => this.stamped(request, op))]);
    if (outcome.failed === 'selection') throw new ImportStateError(NOT_ACTIVE);
    if (outcome.failed === 0) throw new ImportBusyError(BUSY);
    if (outcome.failed !== undefined) return outcome.failed - 1;
    if (structural) request.revision += 1;
    return -1;
  }

  /** A row of this request, with the fields every stored row carries. */
  stamped(request, op) {
    const suffix = `import#${request.id}${op.suffix}`;
    if (!op.put) return { ...op, suffix };
    return { ...op, suffix, put: {
      schemaVersion: SCHEMA_VERSION, expiresAt: request.storageExpiresAt, ...(request.isTestData ? { isTestData: true } : {}), ...op.put
    } };
  }

  /** Push back the storage expiry of every dependent row, then of the request itself. */
  async extendStorage(request, stored) {
    const expiresAt = this.nowSeconds() + STORAGE_SECONDS;
    const prefix = `import#${request.id}`;
    const dependents = [...stored.keys()].filter(suffix => suffix !== prefix).map(suffix => ({
      suffix: suffix.slice(prefix.length), set: { expiresAt }, where: { schemaVersion: SCHEMA_VERSION }
    }));
    for (let start = 0; start < dependents.length; start += MAX_OPS_PER_WRITE) {
      await this.write(request, null, dependents.slice(start, start + MAX_OPS_PER_WRITE));
    }
    await this.write(request, { expiresAt });
    request.storageExpiresAt = expiresAt;
  }

  /** End the request: nothing more can be checked, listed or added under its handles. */
  async end(request) {
    await this.rows.write(this.connectionId, request.childId,
      { selectionRevision: request.selectionRevision, activeRequestId: request.id, setActiveRequestId: null }, []);
  }

  // ---------------------------------------------------------------- candidates

  /** The candidate already held for the same original as `checked`, if any, other than `except`. */
  findSameOriginal(request, checked, except = null) {
    for (const candidate of request.candidates.values()) {
      if (candidate !== except && !candidate.superseded && isSameOriginal(candidate, checked)) return candidate;
    }
    return null;
  }

  /** A checked original that came back new, not yet stored. */
  newCandidate(request, fields) {
    const id = randomUUID();
    return { id, handle: `email_${id}`, superseded: false, status: 'new', ...fields };
  }

  /**
   * Store one check call's results: the new candidates, the earlier handles they replace and
   * the refs that came back unchecked. Conditioned on the request's revision, so two calls
   * arriving together cannot both record the same original.
   */
  async recordChecks(request, { candidates = [], superseded = [], unchecked = [] }) {
    const ops = [];
    const refRows = new Map();
    const refRow = ref => {
      if (!refRows.has(ref)) {
        const known = request.refs.get(ref);
        refRows.set(ref, { uncheckedCount: known?.uncheckedCount || 0, ...(known?.candidateId ? { candidateId: known.candidateId } : {}) });
      }
      return refRows.get(ref);
    };
    for (const candidate of candidates) {
      ops.push({ suffix: `#c#${candidate.id}`, ifAbsent: true, put: {
        ref: candidate.ref, ...(candidate.exactKey ? { exactKey: candidate.exactKey } : {}), nearKeys: candidate.nearKeys,
        valuesDigest: candidate.valuesDigest, forwarded: candidate.forwarded, superseded: false, status: 'new'
      } });
      refRow(candidate.ref).candidateId = candidate.id;
    }
    // Two emails of one call can replace the same held candidate. One write changes a row once.
    for (const earlier of new Set(superseded)) ops.push({ suffix: `#c#${earlier.id}`, set: { superseded: true }, where: { schemaVersion: SCHEMA_VERSION } });
    for (const ref of unchecked) refRow(ref).uncheckedCount += 1;
    for (const [ref, row] of refRows) ops.push({ suffix: `#ref#${ref}`, put: row });
    if (ops.length === 0) return;

    for (let start = 0; start < ops.length; start += MAX_OPS_PER_WRITE) {
      // Each part advances the revision, so a call racing this one is refused, not interleaved.
      await this.write(request, { discoveryClosed: false }, ops.slice(start, start + MAX_OPS_PER_WRITE));
    }
    for (const candidate of candidates) request.candidates.set(candidate.handle, candidate);
    for (const earlier of superseded) earlier.superseded = true;
    for (const [ref, row] of refRows) {
      request.refs.set(ref, { ...row, candidate: row.candidateId ? [...request.candidates.values()].find(c => c.id === row.candidateId) : undefined });
    }
  }

  // ---------------------------------------------------------------- the review list

  /**
   * Fix the ordered set of candidates put to the parent, and close discovery. The list's
   * pages are staged under a new ID and become the request's list only when the whole set is
   * stored. A list that has already been submitted cannot be replaced.
   */
  async freezeList(request, candidateHandles) {
    if (request.list?.decision) {
      throw new ImportStateError('Emails from this list were already sent, so the list cannot change. ' +
        'To add other emails, call begin_email_import again.');
    }
    if (!Array.isArray(candidateHandles) || candidateHandles.length === 0) {
      throw new ImportStateError('A review list needs at least one checked email. With nothing new there is nothing to approve.');
    }
    if (candidateHandles.length > MAX_LIST_SIZE) {
      throw new ImportStateError(`A review list holds at most ${MAX_LIST_SIZE} emails. Fix a list of the first ${MAX_LIST_SIZE}, ` +
        'and after they are added begin a new import request for the rest.');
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
    const id = randomUUID();
    const candidateIds = candidateHandles.map(handle => request.candidates.get(handle).id);
    const pages = Math.ceil(candidateIds.length / LIST_PAGE_SIZE);
    for (let page = 0; page < pages; page++) {
      await this.write(request, null, [{ suffix: `#list#${id}#${page}`, ifAbsent: true,
        put: { candidateIds: candidateIds.slice(page * LIST_PAGE_SIZE, (page + 1) * LIST_PAGE_SIZE) } }]);
    }
    // Published only whole, and only if no decision was frozen on an earlier list meanwhile.
    await this.write(request, { currentListId: id, listPages: pages, discoveryClosed: true }, [], { decision: null });
    request.discoveryClosed = true;
    request.list = {
      id, handle: `review_list_${id}`, candidateHandles: [...candidateHandles],
      requiredDecision: request.reviewMode === 'skipOnce' ? 'skipOnce' : 'approvedList', decision: null
    };
    return request.list;
  }

  /** One decision per list, fixed before the first email is sent. */
  async freezeDecision(request, decision) {
    if (request.list.decision === decision) return;
    await this.write(request, { decision }, [], { decision: null, currentListId: request.list.id });
    request.list.decision = decision;
  }

  /**
   * Mark this email as in flight, just before it is sent, so that a call that dies from here
   * leaves it unconfirmed and not "not saved". The first call to send it freezes its attempt ID
   * with a digest of its sender name and text; every later send, from any call, reuses them.
   * `sendId` names the call sending it: settle uses it to tell whether another call has sent
   * the email since.
   *
   * Resolves to what was unconfirmed before this send ({ saved } or null). When another call
   * moved the email on first, the candidate holds what is stored, and nothing is marked if that
   * is a settled outcome or an attempt with another digest: the caller looks at both.
   */
  async markSending(request, candidate, digest, sendId) {
    for (;;) {
      if (this.isSettled(candidate) || (candidate.attemptId && candidate.submissionDigest !== digest)) return this.unconfirmed(candidate);
      const before = this.unconfirmed(candidate);
      const first = !candidate.attemptId;
      const set = {
        sendId,
        ...(first ? { attemptId: randomUUID(), submissionDigest: digest } : {}),
        // One already in flight or unconfirmed keeps what is known of it.
        ...(before ? {} : { status: 'sending' })
      };
      const refused = await this.write(request, null, [{ suffix: `#c#${candidate.id}`, set,
        where: first ? { attemptId: null } : { attemptId: candidate.attemptId, status: candidate.status } }]);
      if (refused === -1) {
        Object.assign(candidate, set);
        return before;
      }
      // Another call moved the email on: decide again from what it stored.
      await this.readAgain(request, [candidate]);
      if (!candidate.attemptId) throw new ImportBusyError(BUSY);
    }
  }

  isSettled(candidate) {
    return SETTLED.has(candidate.status);
  }

  /**
   * What is known of an email whose save was never confirmed: `{ saved }` for an answer that
   * never came (true when the API said it was saved, 'unknown' otherwise) or an attempt frozen
   * with no outcome recorded, since the call that froze it may have died after sending. Null
   * for an email that was never sent, was answered, or whose last request was refused before
   * any write (markSending marks it as sending before it is sent again).
   */
  unconfirmed(candidate) {
    if (candidate.status === 'uncertain') return { saved: candidate.saved };
    if (candidate.status === 'sending') return { saved: 'unknown' };
    return null;
  }

  /**
   * Keep one email's outcome, as codes only. An outcome that cannot change is kept unless
   * another call settled the email first, so that only one call ever reports it. A refusal that
   * saved nothing, or a missing answer, speaks for this call's own send alone: it is kept only
   * while no other call has sent the email since. Resolves false when what is stored stands
   * instead; the candidate then holds it.
   */
  async settle(request, candidate, result, sendId) {
    const fields = { status: result.outcome === 'failed' && result.retryable ? 'retry' : result.outcome };
    if (result.outcome === 'added') Object.assign(fields, { journalEntryId: result.journalEntryId, date: result.date, analysis: result.analysis });
    if (result.outcome === 'uncertain') fields.saved = result.saved;
    if (result.code) fields.outcomeCode = result.code;
    const final = SETTLED.has(fields.status);
    const where = { attemptId: candidate.attemptId, settled: null };
    if (fields.status === 'retry') Object.assign(where, { status: 'sending', sendId });
    // "Saved" is never replaced by "unknown".
    else if (fields.status === 'uncertain' && fields.saved !== true) Object.assign(where, { sendId, saved: candidate.saved ?? null });
    const refused = await this.write(request, null, [{ suffix: `#c#${candidate.id}`,
      set: { ...fields, ...(final ? { settled: true } : {}) }, where }]);
    if (refused !== -1) {
      await this.readAgain(request, [candidate]);
      return false;
    }
    Object.assign(candidate, fields);
    return true;
  }

  /**
   * Read emails of this request again, into the candidates this call holds: the given ones, or
   * every one. Calls that overlap each work from the copy they read when they began. Once a
   * request has ended nothing more is written to it, so a read after that is the last word.
   */
  async readAgain(request, candidates) {
    const prefix = `import#${request.id}#c#`;
    const read = suffix => this.rows.readRequest(this.connectionId, request.childId, suffix);
    const stored = candidates
      ? new Map((await Promise.all(candidates.map(candidate => read(`${prefix}${candidate.id}`)))).flatMap(found => [...found]))
      : await read(prefix);
    for (const candidate of candidates || request.candidates.values()) Object.assign(candidate, stored.get(`${prefix}${candidate.id}`));
  }

  /** True once every email on the list has an outcome that cannot change. */
  isListSettled(request) {
    return request.list.candidateHandles.every(handle => this.isSettled(request.candidates.get(handle)));
  }

  /**
   * Whether every email on the list has its outcome stored. Calls Claude sends together each
   * settle their own emails, so the ones still open in this call's copy are read again first.
   * With more open than calls sent together could have settled, the list is not done.
   */
  async readListSettled(request) {
    const open = request.list.candidateHandles.map(handle => request.candidates.get(handle)).filter(candidate => !this.isSettled(candidate));
    if (open.length > MAX_OPEN_TO_READ_AGAIN) return false;
    await this.readAgain(request, open);
    return this.isListSettled(request);
  }
}
