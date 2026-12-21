import { normalizeAllowedTools, assertToolAllowed } from '../../lib/toolAccess.js';
import { createLogger } from '../../utils/logger.js';
import { VMApiClient } from '../../clients/vmApiClient.js';

const logger = createLogger('SelectChildTool');

export class SelectChildTool {
  constructor(sessionManager, apiOptions = {}, mcpOptions = {}) {
    this.allowedTools = normalizeAllowedTools(apiOptions.allowedTools);
    this.sessionManager = sessionManager;
    this.apiClient = new VMApiClient(apiOptions);
    this.mcpOptions = mcpOptions;
  }

  static get definition() {
    return {
      name: 'select_child',
      description: 'Select a child to work with by name. This sets the active child for all subsequent tool calls in this session.',
      inputSchema: {
        type: 'object',
        properties: {
          childName: {
            type: 'string',
            description: 'Name of the child (full name, preferred name, or nickname)'
          }
        },
        required: ['childName']
      }
    };
  }

  async execute(args, session) {
    assertToolAllowed(this.allowedTools, this.constructor.definition.name);
    const { childName } = args;
    
    if (!childName) {
      throw new Error('Child name is required');
    }

    // Check if child switching is disabled (embedded app mode)
    if (this.mcpOptions.allowChildSwitching === false) {
      throw new Error('Child switching is not available in this context. Please use the child picker at the top of the app to switch to a different child.');
    }

    // Get cached children or fetch
    let children = session.childrenCache;
    if (!children) {
      children = await this.apiClient.getChildren(session.userId);
      this.sessionManager.updateSession(session.sessionId, {
        childrenCache: children
      });
    }

    // Find matching child (case-insensitive)
    const searchName = childName.toLowerCase();
    const child = children.find(c => {
      if (c.fullName?.toLowerCase() === searchName) return true;
      if (c.preferredName?.toLowerCase() === searchName) return true;
      if (c.nicknames?.some(n => n.toLowerCase() === searchName)) return true;
      // Also check if the search name is contained in any name
      if (c.fullName?.toLowerCase().includes(searchName)) return true;
      if (c.preferredName?.toLowerCase().includes(searchName)) return true;
      return false;
    });

    if (!child) {
      const availableCount = children.length;
      throw new Error(`Child "${childName}" not found. You have access to ${availableCount} children. Use "list_children" to see available options.`);
    }

    // Set selected child in session state - use full name for consistency
    // Awaited: the hosted tools store the selection through the API (hosted/src/hostedSession.js).
    await this.sessionManager.setSelectedChild(session.sessionId, child.childId, child.fullName);
    
    logger.info('Child selected', { 
      childId: child.childId,
      // childName redacted for PHI compliance
    });

    return `Selected child: ${child.preferredName || child.fullName}. You can now ask questions about this child's behavior, journal entries, medications, and more.`;
  }
}
