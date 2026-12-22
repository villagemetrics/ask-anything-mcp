// The earlier protocol's sessions and call records (hosted/src/callStore.js) held in memory, for
// tests of the HTTP boundary that need no table. The live suite runs the stored one.
//
//   const calls = new MemoryCallStore();
//   createHostedHandler({ ..., callStore: calls });
//   calls.failing = true;      // every read and write now throws, as an unreachable table would
import { randomBytes } from 'node:crypto';

export class MemoryCallStore {
  constructor() {
    this.sessions = new Set();
    this.calls = new Map();
    this.failing = false;
  }

  key(connectionId, sessionId, rpcId) {
    if (this.failing) throw new Error('the table cannot be reached');
    return `${connectionId} ${sessionId} ${JSON.stringify(rpcId)}`;
  }

  async openSession(connectionId) {
    const sessionId = randomBytes(32).toString('base64url');
    this.sessions.add(this.key(connectionId, sessionId));
    return sessionId;
  }

  async sessionIsLive(connectionId, sessionId) {
    return this.sessions.has(this.key(connectionId, sessionId));
  }

  async register(connectionId, sessionId, rpcId) {
    const key = this.key(connectionId, sessionId, rpcId);
    if (!this.calls.has(key)) {
      this.calls.set(key, 'running');
      return 'registered';
    }
    return this.calls.get(key) === 'cancelled' ? 'cancelled' : 'duplicate';
  }

  async cancel(connectionId, sessionId, rpcId) {
    const key = this.key(connectionId, sessionId, rpcId);
    if (!this.calls.has(key) || this.calls.get(key) === 'running') this.calls.set(key, 'cancelled');
  }

  async isRunning(connectionId, sessionId, rpcId) {
    return this.calls.get(this.key(connectionId, sessionId, rpcId)) === 'running';
  }

  async complete(connectionId, sessionId, rpcId) {
    const key = this.key(connectionId, sessionId, rpcId);
    if (this.calls.get(key) === 'running') this.calls.set(key, 'completed');
  }
}
