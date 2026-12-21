// Where the email import tools keep a request between calls: rows of assistant_tool_state under
// the selected child, beside the approval's selection (remote AI access technical design, data
// model). This is the storage boundary src/emailImport/importRequests.js writes through.
//
//   child#{childId} / connection#{connectionId}#selection            { selectionRevision, activeRequestId?, expiresAt }
//   child#{childId} / connection#{connectionId}#import#{request}...  the request, its refs, candidates and list pages
//
//   const rows = createImportRows({ tableName: 'assistant_tool_state' });
//   await rows.readSelection(connectionId, childId);                 // { selectionRevision, activeRequestId, isTestData } or null
//   await rows.readRequest(connectionId, childId, 'import#<id>');    // Map of item suffix -> row
//   await rows.write(connectionId, childId, { selectionRevision, activeRequestId }, ops);
//   //   -> { ok: true } | { failed: 'selection' } | { failed: <index of the op whose condition failed> }
//
// Every write is one transaction that requires the child's guard (API-owned, only ever checked
// here) and the same live revision on both selection rows, and pushes their two expiries back
// together. So a deleted child, a changed selection or a newer import request refuses it.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { IDLE_SECONDS, pointerKey, selectionKey, guardKey, collided, afterCollision, MAX_COLLISIONS } from './selectionStore.js';

// Besides the caller's rows a write carries the guard and the two selection rows; DynamoDB takes 100.
const MAX_OPS = 97;

export function createImportRows({ tableName, client = DynamoDBDocumentClient.from(new DynamoDBClient({})), now = () => Date.now() }) {
  const nowSeconds = () => Math.floor(now() / 1000);
  const itemKey = (childId, connectionId, suffix) => ({ partition: `child#${childId}`, item: `connection#${connectionId}#${suffix}` });

  async function read(Key) {
    const result = await client.send(new GetCommand({ TableName: tableName, Key, ConsistentRead: true }));
    return result.Item || null;
  }

  /** One caller's row as a transaction item. A null in `where` requires the field to be absent. */
  function transactItem(childId, connectionId, op) {
    const Key = itemKey(childId, connectionId, op.suffix);
    if (op.put) {
      return { Put: {
        TableName: tableName, Item: { ...Key, ...op.put },
        ...(op.ifAbsent ? { ConditionExpression: 'attribute_not_exists(#partition)', ExpressionAttributeNames: { '#partition': 'partition' } } : {})
      } };
    }
    const names = {};
    const values = {};
    const sets = Object.entries(op.set).map(([field, value], index) => {
      names[`#s${index}`] = field;
      values[`:s${index}`] = value;
      return `#s${index} = :s${index}`;
    });
    const conditions = Object.entries(op.where).map(([field, value], index) => {
      names[`#w${index}`] = field;
      if (value === null) return `attribute_not_exists(#w${index})`;
      values[`:w${index}`] = value;
      return `#w${index} = :w${index}`;
    });
    return { Update: {
      TableName: tableName, Key,
      UpdateExpression: `SET ${sets.join(', ')}`,
      ConditionExpression: conditions.join(' AND '),
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values
    } };
  }

  return {
    /** The approval's live selection of this child, or null: both rows, one revision, used within 24 hours. */
    async readSelection(connectionId, childId) {
      const [pointer, selection] = await Promise.all([read(pointerKey(connectionId)), read(selectionKey(childId, connectionId))]);
      const live = row => row && row.selectionRevision === pointer?.selectionRevision && row.expiresAt > nowSeconds();
      if (!live(pointer) || !live(selection)) return null;
      return {
        selectionRevision: selection.selectionRevision,
        activeRequestId: selection.activeRequestId || null,
        isTestData: selection.isTestData === true
      };
    },

    /** Every stored row whose item begins with this suffix, read strongly and to the last page. */
    async readRequest(connectionId, childId, prefix) {
      const found = new Map();
      const lead = `connection#${connectionId}#`;
      let ExclusiveStartKey;
      do {
        const page = await client.send(new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: '#partition = :partition AND begins_with(#item, :prefix)',
          ExpressionAttributeNames: { '#partition': 'partition', '#item': 'item' },
          ExpressionAttributeValues: { ':partition': `child#${childId}`, ':prefix': `${lead}${prefix}` },
          ConsistentRead: true,
          ExclusiveStartKey
        }));
        for (const row of page.Items || []) found.set(row.item.slice(lead.length), row);
        ExclusiveStartKey = page.LastEvaluatedKey;
      } while (ExclusiveStartKey);
      return found;
    },

    async write(connectionId, childId, { selectionRevision, activeRequestId, setActiveRequestId }, ops) {
      if (ops.length > MAX_OPS) throw new Error('An import write holds too many rows for one transaction');
      const expiresAt = nowSeconds() + IDLE_SECONDS;
      const selectionValues = { ':expiresAt': expiresAt, ':revision': selectionRevision };
      let selectionUpdate = 'SET expiresAt = :expiresAt';
      let selectionCondition = 'selectionRevision = :revision';
      if (activeRequestId !== undefined) {
        selectionCondition += ' AND activeRequestId = :request';
        selectionValues[':request'] = activeRequestId;
      }
      if (setActiveRequestId === null) selectionUpdate += ' REMOVE activeRequestId';
      else if (setActiveRequestId !== undefined) {
        selectionUpdate += ', activeRequestId = :next';
        selectionValues[':next'] = setActiveRequestId;
      }
      const TransactItems = [
        { ConditionCheck: { TableName: tableName, Key: guardKey(childId), ConditionExpression: 'attribute_exists(#partition)', ExpressionAttributeNames: { '#partition': 'partition' } } },
        { Update: {
          TableName: tableName, Key: pointerKey(connectionId),
          UpdateExpression: 'SET expiresAt = :expiresAt', ConditionExpression: 'selectionRevision = :revision',
          ExpressionAttributeValues: { ':expiresAt': expiresAt, ':revision': selectionRevision }
        } },
        { Update: {
          TableName: tableName, Key: selectionKey(childId, connectionId),
          UpdateExpression: selectionUpdate, ConditionExpression: selectionCondition, ExpressionAttributeValues: selectionValues
        } },
        ...ops.map(op => transactItem(childId, connectionId, op))
      ];
      // Calls made together overlap on the selection rows. That is contention, not a change:
      // wait a short random time and send the same write again.
      for (let collisions = 0; ; collisions++) {
        try {
          await client.send(new TransactWriteCommand({ TransactItems }));
          return { ok: true };
        } catch (error) {
          const reasons = error?.name === 'TransactionCanceledException' ? (error.CancellationReasons || []) : null;
          const failed = reasons ? reasons.findIndex(reason => reason.Code === 'ConditionalCheckFailed') : -1;
          if (failed !== -1) return { failed: failed < 3 ? 'selection' : failed - 3 };
          if (!collided(error) || collisions >= MAX_COLLISIONS) throw error;
          await afterCollision(collisions);
        }
      }
    }
  };
}
