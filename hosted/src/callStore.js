// Sessions and import-call records for Claude's earlier protocol, kept in assistant_tool_state
// under the approval (remote AI access technical design, "Hosted tools"). On that protocol a
// call is cancelled by a separate request, which may reach another invocation of this function:
// the record is how the invocation doing the work learns of it.
//
//   connection#{connectionId} / session#{sessionDigest}              { expiresAt }   24 hours idle
//   connection#{connectionId} / call#{sessionDigest}#{idDigest}      { state: running | cancelled | completed, deadline?, expiresAt }
//
//   const calls = createCallStore({ tableName: 'assistant_tool_state' });
//   const sessionId = await calls.openSession(connectionId);                 // after a successful initialize
//   await calls.sessionIsLive(connectionId, sessionId);                      // false: unknown, expired or another approval's
//   await calls.register(connectionId, sessionId, rpcId, deadlineEpochMs);   // 'registered' | 'cancelled' | 'duplicate'
//   await calls.cancel(connectionId, sessionId, rpcId);                      // from notifications/cancelled
//   await calls.isRunning(connectionId, sessionId, rpcId);                   // before each dispatch
//   await calls.complete(connectionId, sessionId, rpcId);
//
// IDs are stored only as SHA-256 digests. A call's digest keeps the JSON type of its ID, so 1 and
// "1" are different calls. A cancellation's reason is never stored.
import { createHash, randomBytes } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const SESSION_IDLE_SECONDS = 24 * 60 * 60;
// A session in use has its expiry pushed back once it has run down by this much.
const SESSION_REFRESH_AFTER_SECONDS = 5 * 60;
// Long enough for the 45-second call and a notification racing it.
const CALL_SECONDS = 2 * 60;
const SCHEMA_VERSION = 1;

const digest = value => createHash('sha256').update(value).digest('hex');
const conditionFailed = error => error?.name === 'ConditionalCheckFailedException';

export function createCallStore({ tableName, client = DynamoDBDocumentClient.from(new DynamoDBClient({})), now = () => Date.now() }) {
  const nowSeconds = () => Math.floor(now() / 1000);
  const sessionKey = (connectionId, sessionId) => ({ partition: `connection#${connectionId}`, item: `session#${digest(sessionId)}` });
  const callKey = (connectionId, sessionId, rpcId) =>
    ({ partition: `connection#${connectionId}`, item: `call#${digest(sessionId)}#${digest(JSON.stringify(rpcId))}` });

  /** Writes a call row only where there is none. False when one is already there. */
  async function putIfAbsent(Key, fields) {
    try {
      await client.send(new PutCommand({
        TableName: tableName,
        Item: { ...Key, schemaVersion: SCHEMA_VERSION, expiresAt: nowSeconds() + CALL_SECONDS, ...fields },
        ConditionExpression: 'attribute_not_exists(#partition)',
        ExpressionAttributeNames: { '#partition': 'partition' }
      }));
      return true;
    } catch (error) {
      if (conditionFailed(error)) return false;
      throw error;
    }
  }

  /** Moves a call from running to another state. False when it was not running. */
  async function leaveRunning(Key, state) {
    try {
      await client.send(new UpdateCommand({
        TableName: tableName, Key,
        UpdateExpression: 'SET #state = :next',
        ConditionExpression: '#state = :running',
        ExpressionAttributeNames: { '#state': 'state' },
        ExpressionAttributeValues: { ':next': state, ':running': 'running' }
      }));
      return true;
    } catch (error) {
      if (conditionFailed(error)) return false;
      throw error;
    }
  }

  return {
    async openSession(connectionId) {
      const sessionId = randomBytes(32).toString('base64url');
      await client.send(new PutCommand({
        TableName: tableName,
        Item: { ...sessionKey(connectionId, sessionId), schemaVersion: SCHEMA_VERSION, expiresAt: nowSeconds() + SESSION_IDLE_SECONDS }
      }));
      return sessionId;
    },

    /** Whether this approval opened this session and used it in the last 24 hours. A live session is kept alive. */
    async sessionIsLive(connectionId, sessionId) {
      const Key = sessionKey(connectionId, sessionId);
      const { Item } = await client.send(new GetCommand({ TableName: tableName, Key, ConsistentRead: true }));
      if (!Item || !(Item.expiresAt > nowSeconds())) return false;
      if (Item.expiresAt - nowSeconds() < SESSION_IDLE_SECONDS - SESSION_REFRESH_AFTER_SECONDS) {
        try {
          // Only a session that is still live is extended.
          await client.send(new UpdateCommand({
            TableName: tableName, Key,
            UpdateExpression: 'SET expiresAt = :expiresAt',
            ConditionExpression: 'expiresAt > :now',
            ExpressionAttributeValues: { ':expiresAt': nowSeconds() + SESSION_IDLE_SECONDS, ':now': nowSeconds() }
          }));
        } catch (error) {
          if (conditionFailed(error)) return false;
          throw error;
        }
      }
      return true;
    },

    /** Records a call once. A cancellation that arrived first, or an ID already used, blocks it. */
    async register(connectionId, sessionId, rpcId, deadlineEpochMs) {
      const Key = callKey(connectionId, sessionId, rpcId);
      if (await putIfAbsent(Key, { state: 'running', deadline: new Date(deadlineEpochMs).toISOString() })) return 'registered';
      const { Item } = await client.send(new GetCommand({ TableName: tableName, Key, ConsistentRead: true }));
      return Item?.state === 'cancelled' ? 'cancelled' : 'duplicate';
    },

    /** Marks the matching call cancelled. A duplicate, or a notification for a finished call, changes nothing. */
    async cancel(connectionId, sessionId, rpcId) {
      const Key = callKey(connectionId, sessionId, rpcId);
      // Arriving before the call itself, it leaves a marker that blocks the call's registration.
      if (await putIfAbsent(Key, { state: 'cancelled' })) return;
      await leaveRunning(Key, 'cancelled');
    },

    async isRunning(connectionId, sessionId, rpcId) {
      const { Item } = await client.send(new GetCommand({ TableName: tableName, Key: callKey(connectionId, sessionId, rpcId), ConsistentRead: true }));
      return Item?.state === 'running' && Item.expiresAt > nowSeconds();
    },

    /** Only a running call becomes completed. */
    complete(connectionId, sessionId, rpcId) {
      return leaveRunning(callKey(connectionId, sessionId, rpcId), 'completed');
    }
  };
}
