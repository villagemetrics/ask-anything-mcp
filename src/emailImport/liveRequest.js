/**
 * The checks every import call after begin_email_import makes before it uses a stored
 * request: the approval still lets Claude make changes, the request is still the live one,
 * and it was begun under the permission the approval has now. A permission that was turned
 * off and on again is a different one, so a list approved before does not come back with it.
 *
 *   const request = await liveRequest(context, session, () => context.requests.resolve(handle, session));
 *   request.childLabel      // the child's current name, read for this call and never stored
 */

import { refusalMessage } from './importApi.js';
import { ImportBusyError, ImportStateError, sha256 } from './importRequests.js';

export async function liveRequest(context, session, resolve) {
  if (context.grant.allowChanges !== true) throw new ImportStateError(refusalMessage('refused', 'MCP_CHANGES_DISABLED'));
  const resolved = await resolve();
  const request = resolved.request || resolved;
  if (request.permissionVersion !== context.grant.permissionVersion) {
    await context.requests.end(request);
    throw new ImportStateError(refusalMessage('stale'));
  }
  const child = session.childrenCache?.find(candidate => candidate.childId === request.childId);
  request.childLabel = child?.preferredName || child?.fullName || 'this child';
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
