// The tool core's session, for one hosted request. Nothing here outlives the request: the
// selected child is read from stored state at the start of a call that needs one, and
// select_child stores it through the API.
//
//   const sessions = new HostedSessionManager({ connectionId, selectionStore, apiClient });
//   const sessionId = sessions.open();
//   await sessions.loadSelection(sessionId);     // before a tool that works on the selected child
import { SessionManager } from '../../src/session/sessionManager.js';
import { CONNECTION_ENDED_MESSAGE } from '../../src/clients/vmApiClient.js';

const SELECT_ATTEMPTS = 5;
// Before reading the selection again after another conversation changed it: a short random wait,
// so two conversations selecting at the same moment do not keep meeting.
const afterChange = attempt => new Promise(resolve => setTimeout(resolve, Math.random() * 60 * (attempt + 1)));

export class HostedSessionManager extends SessionManager {
  constructor({ connectionId, selectionStore, apiClient }) {
    super();
    this.connectionId = connectionId;
    this.selectionStore = selectionStore;
    this.apiClient = apiClient;
  }

  open() {
    return this.createSession(this.connectionId);
  }

  /** Puts the approval's stored selection, with the child's current name, into the session. */
  async loadSelection(sessionId) {
    const children = await this.apiClient.getChildren();
    this.updateSession(sessionId, { childrenCache: children });
    const selected = await this.selectionStore.resolve(this.connectionId, children.map(child => child.childId));
    if (!selected) return;
    const child = children.find(candidate => candidate.childId === selected.childId);
    this.updateSession(sessionId, { selectedChildId: child.childId, selectedChildName: child.fullName });
  }

  async setSelectedChild(sessionId, childId, childName) {
    for (let attempt = 0; attempt < SELECT_ATTEMPTS; attempt++) {
      const pointer = await this.selectionStore.readPointer(this.connectionId);
      const { status } = await this.apiClient.putAssistantSelection(childId, pointer?.selectionRevision ?? null);
      if (status === 200) return super.setSelectedChild(sessionId, childId, childName);
      if (status === 401) throw new Error(CONNECTION_ENDED_MESSAGE);
      if (status === 403) throw new Error('That child is not available to this connection. Use "list_children" to see the children you can select.');
      // 412: another conversation changed the selection since it was read. Read it again.
      if (status !== 412) break;
      await afterChange(attempt);
    }
    throw new Error('The selection could not be saved. Try again.');
  }
}
