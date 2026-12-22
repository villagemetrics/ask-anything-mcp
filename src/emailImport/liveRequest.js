/**
 * The checks every import call after begin_email_import makes before it uses a stored
 * request: the approval still lets Claude make changes, the request is still the live one,
 * and it was begun under the permission the approval has now. A permission that was turned
 * off and on again is a different one, so a list approved before does not come back with it.
 *
 *   const request = await liveRequest(context, session, () => context.requests.resolve(handle, session));
 *   request.childLabel      // the child's current name, read for this call and never stored
 *
 * A permission that is off, or is not the one the request began under, throws
 * PermissionStopped, which carries the request when it could still be read. A changed
 * permission ends the request. Nothing is sent, and the call that finds out, whichever tool
 * it is, says what the request holds: nothing more can be asked of it later.
 *
 *   catch (error) { return answerWhenStopped(context, error); }   // earlier outcomes, or the error again
 */

import { refusalMessage } from './importApi.js';
import { ImportBusyError, ImportStateError, sha256 } from './importRequests.js';

/** The parent's permission no longer lets this import go on. `request` is there when it could still be read. */
export class PermissionStopped extends ImportStateError {
  constructor(message, request) {
    super(message);
    this.request = request;
  }
}

function labelled(session, resolved) {
  const request = resolved.request || resolved;
  const child = session.childrenCache?.find(candidate => candidate.childId === request.childId);
  request.childLabel = child?.preferredName || child?.fullName || 'this child';
  return request;
}

export async function liveRequest(context, session, resolve) {
  if (context.grant.allowChanges !== true) {
    let request;
    try {
      request = labelled(session, await resolve());
    } catch (error) {
      // A request that is no longer live has nothing to report: the refusal stands alone.
      if (!(error instanceof ImportStateError) || error instanceof ImportBusyError) throw error;
    }
    throw new PermissionStopped(refusalMessage('refused', 'MCP_CHANGES_DISABLED'), request);
  }
  const resolved = await resolve();
  const request = labelled(session, resolved);
  if (request.permissionVersion !== context.grant.permissionVersion) {
    await context.requests.end(request);
    // A call still running may have stored an outcome since the request was read.
    await context.requests.readAgain(request);
    throw new PermissionStopped(refusalMessage('stale'), request);
  }
  return resolved;
}

/**
 * What an ended import holds for the emails of its list, other than the `carried` handles a
 * call reports itself, by outcome: each one an earlier call stored, and each email whose save
 * was never confirmed. Nothing more can be asked of an ended request, so this is the last word
 * on them. Kept to handles and codes, so that a whole list of 2,000 stays near the size of its
 * review. An email in no group was never sent.
 *
 *   { added: [handle], failed: [{ candidateHandle, code }], uncertain: [{ candidateHandle, saved }], omit: [handle] }
 */
export function earlierOutcomes(requests, request, list, carried = []) {
  const reported = new Set(carried);
  const earlier = { added: [], failed: [], uncertain: [], omit: [] };
  for (const handle of list.candidateHandles) {
    if (reported.has(handle)) continue;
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

/**
 * The answer of a check or review call that found the permission changed: what earlier
 * additions left for each email of the list. With nothing sent from a list there is nothing
 * to report, and the error is thrown on as the refusal it is, like any other error.
 */
export function answerWhenStopped(context, error) {
  const request = error instanceof PermissionStopped ? error.request : undefined;
  const earlier = request?.list ? earlierOutcomes(context.requests, request, request.list) : {};
  if (Object.keys(earlier).length === 0) throw error;
  return { child: request.childLabel, complete: false, ended: true, message: error.message, earlierOutcomes: earlier };
}

/** The digest a candidate is bound by: the sender, subject and arrival time it was checked with. */
export function valuesDigestOf({ senderAddress, subject, arrivedAtMs, forwarded }) {
  return sha256(JSON.stringify([senderAddress, subject, arrivedAtMs, forwarded === true]));
}

// Claude sends several calls at once. When two advance one import request together, the later
// write is refused; that call reads the request again and starts over, this many times at most.
const BUSY_RETRIES = 4;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Runs one tool call from the top again when another call advanced its request first. Safe
 * because a refused write stored nothing, and nothing is sent to be added before the write
 * that can be refused this way.
 *
 *   return startingOverWhenBusy(() => this.run(args, session, call));
 */
export async function startingOverWhenBusy(run, { sleep = pause, random = Math.random } = {}) {
  for (let tries = 0; ; tries++) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof ImportBusyError) || tries >= BUSY_RETRIES) throw error;
      await sleep(Math.round((25 + random() * 100) * (tries + 1)));
    }
  }
}
