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
 * PermissionStopped. A changed permission ends the request, and the error carries what was
 * resolved. With the permission off the request is not read at all, unless the caller asks
 * to report what it holds (add_email_journal_entries does):
 *
 *   await liveRequest(context, session, resolve, { reportWhenOff: true });   // error.resolved, when it could be read
 */

import { refusalMessage } from './importApi.js';
import { ImportBusyError, ImportStateError, sha256 } from './importRequests.js';

/** The parent's permission no longer lets this import go on. `resolved` is the request (and its list) when it could still be read. */
export class PermissionStopped extends ImportStateError {
  constructor(message, resolved) {
    super(message);
    this.resolved = resolved;
  }
}

function labelled(session, resolved) {
  const request = resolved.request || resolved;
  const child = session.childrenCache?.find(candidate => candidate.childId === request.childId);
  request.childLabel = child?.preferredName || child?.fullName || 'this child';
  return request;
}

export async function liveRequest(context, session, resolve, { reportWhenOff = false } = {}) {
  if (context.grant.allowChanges !== true) {
    let resolved;
    if (reportWhenOff) {
      try {
        resolved = await resolve();
        labelled(session, resolved);
      } catch (error) {
        // A request that is no longer live has nothing to report: the refusal stands alone.
        if (!(error instanceof ImportStateError) || error instanceof ImportBusyError) throw error;
      }
    }
    throw new PermissionStopped(refusalMessage('refused', 'MCP_CHANGES_DISABLED'), resolved);
  }
  const resolved = await resolve();
  const request = labelled(session, resolved);
  if (request.permissionVersion !== context.grant.permissionVersion) {
    await context.requests.end(request);
    throw new PermissionStopped(refusalMessage('stale'), resolved);
  }
  return resolved;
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
