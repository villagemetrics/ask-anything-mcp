// The child an approval is working with, read from assistant_tool_state. Conversations share one
// selection per approval. Only the API can make one (the selection PUT); this reads it, keeps
// it alive while it is used and clears a pointer that no longer leads anywhere.
//
//   connection#{connectionId} / selection                     { selectionRevision, expiresAt }   the pointer
//   child#{childId} / connection#{connectionId}#selection     { selectionRevision, expiresAt }   the selection
//   guard#{childId} / active                                  API-owned; every write here requires it
//
//   const store = createSelectionStore({ tableName: 'assistant_tool_state' });
//   const pointer = await store.readPointer(connectionId);              // null when there is none
//   const selected = await store.resolve(connectionId, childIds);       // { childId } or null
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, DeleteCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';

/** A selection nobody has used for this long is over. */
export const IDLE_SECONDS = 24 * 60 * 60;
// A selection in use has its expiry pushed back once it has run down by this much.
const REFRESH_AFTER_SECONDS = 5 * 60;

export class SelectionUnavailableError extends Error {
  constructor(cause) {
    super('VillageMetrics could not check which child is selected. Try again.', { cause });
    this.name = 'SelectionUnavailableError';
  }
}

export const pointerKey = connectionId => ({ partition: `connection#${connectionId}`, item: 'selection' });
export const selectionKey = (childId, connectionId) => ({ partition: `child#${childId}`, item: `connection#${connectionId}#selection` });
export const guardKey = childId => ({ partition: `guard#${childId}`, item: 'active' });

const conditionFailed = error => error?.name === 'ConditionalCheckFailedException' ||
  (error?.name === 'TransactionCanceledException' && (error.CancellationReasons || []).some(reason => reason.Code === 'ConditionalCheckFailed'));

// Claude calls several tools at once, and each request's writes here can overlap another's, or the
// API's selection change, on the same rows. DynamoDB refuses the overlap; nothing has changed.
export const collided = error => error?.name === 'TransactionConflictException' || error?.name === 'TransactionInProgressException' ||
  (error?.name === 'TransactionCanceledException' && (error.CancellationReasons || []).some(reason => reason.Code === 'TransactionConflict'));
export const MAX_COLLISIONS = 10;
export const afterCollision = collisions => new Promise(resolve => setTimeout(resolve, Math.random() * Math.min(400, 25 * 2 ** collisions)));
const COLLIDED = Symbol('collided');

export function createSelectionStore({ tableName, client = DynamoDBDocumentClient.from(new DynamoDBClient({})), now = () => Date.now() }) {
  const nowSeconds = () => Math.floor(now() / 1000);

  async function read(Key) {
    const result = await client.send(new GetCommand({ TableName: tableName, Key, ConsistentRead: true }));
    return result.Item || null;
  }

  /** Removes the pointer if it still holds this revision. False when it has changed since it was read; COLLIDED when the write overlapped another. */
  async function clearPointer(connectionId, selectionRevision) {
    try {
      await client.send(new DeleteCommand({
        TableName: tableName,
        Key: pointerKey(connectionId),
        ConditionExpression: 'attribute_not_exists(#partition) OR selectionRevision = :revision',
        ExpressionAttributeNames: { '#partition': 'partition' },
        ExpressionAttributeValues: { ':revision': selectionRevision }
      }));
      return true;
    } catch (error) {
      if (conditionFailed(error)) return false;
      if (collided(error)) return COLLIDED;
      throw error;
    }
  }

  /** Pushes both expiries back together. False when the guard or either revision no longer matches; COLLIDED when the write overlapped another. */
  async function keepAlive(connectionId, childId, selectionRevision) {
    const update = Key => ({
      Update: {
        TableName: tableName,
        Key,
        UpdateExpression: 'SET expiresAt = :expiresAt',
        ConditionExpression: 'selectionRevision = :revision',
        ExpressionAttributeValues: { ':expiresAt': nowSeconds() + IDLE_SECONDS, ':revision': selectionRevision }
      }
    });
    try {
      await client.send(new TransactWriteCommand({
        TransactItems: [
          { ConditionCheck: { TableName: tableName, Key: guardKey(childId), ConditionExpression: 'attribute_exists(#partition)', ExpressionAttributeNames: { '#partition': 'partition' } } },
          update(pointerKey(connectionId)),
          update(selectionKey(childId, connectionId))
        ]
      }));
      return true;
    } catch (error) {
      if (conditionFailed(error)) return false;
      if (collided(error)) return COLLIDED;
      throw error;
    }
  }

  async function resolveOnce(connectionId, childIds) {
    const pointer = await read(pointerKey(connectionId));
    if (!pointer) return { selected: null };
    const live = row => row && row.selectionRevision === pointer.selectionRevision && row.expiresAt > nowSeconds();
    let match = null;
    if (live(pointer)) {
      // Every read must finish: a child whose row could not be read might be the selected one.
      const rows = await Promise.all(childIds.map(childId => read(selectionKey(childId, connectionId))));
      const index = rows.findIndex(live);
      if (index !== -1) match = { childId: childIds[index], row: rows[index] };
    }
    const written = outcome => (outcome === COLLIDED ? { collided: true } : { changed: true });
    if (!match) {
      const cleared = await clearPointer(connectionId, pointer.selectionRevision);
      return cleared === true ? { selected: null } : written(cleared);
    }
    const soonest = Math.min(pointer.expiresAt, match.row.expiresAt);
    if (soonest - nowSeconds() < IDLE_SECONDS - REFRESH_AFTER_SECONDS) {
      const kept = await keepAlive(connectionId, match.childId, pointer.selectionRevision);
      if (kept !== true) return written(kept);
    }
    return { selected: { childId: match.childId } };
  }

  return {
    async readPointer(connectionId) {
      try {
        return await read(pointerKey(connectionId));
      } catch (error) {
        throw new SelectionUnavailableError(error);
      }
    },

    /**
     * The approval's selected child among `childIds`, the children the API lists for it now, or
     * null. A selection idle for 24 hours, or one that matches no listed child, is cleared and
     * answered as none. A read that does not finish throws; it is never taken as "none".
     */
    async resolve(connectionId, childIds) {
      try {
        // A change is read again at once, three times at most. An overlap waits a short random
        // time first, and is counted on its own: the request that won has usually done the work.
        for (let changes = 0, collisions = 0; changes < 3 && collisions <= MAX_COLLISIONS;) {
          const answer = await resolveOnce(connectionId, childIds);
          if (answer.collided) await afterCollision(collisions++);
          else if (answer.changed) changes++;
          else return answer.selected;
        }
      } catch (error) {
        throw new SelectionUnavailableError(error);
      }
      throw new SelectionUnavailableError(new Error('The selection kept changing while it was read'));
    }
  };
}
