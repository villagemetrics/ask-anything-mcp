import { expect } from 'chai';
import { SessionManager } from '../../src/session/sessionManager.js';
import { SelectChildTool } from '../../src/tools/session/selectChild.js';

describe('Child Selection Tools', function() {
  
  describe('Embedded App Mode (Child Switching Disabled)', function() {
    let sessionManager;
    let selectChildTool;
    
    beforeEach(function() {
      sessionManager = new SessionManager();
      // Initialize with child switching disabled (embedded app mode)
      const apiOptions = { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token' };
      const mcpOptions = { allowChildSwitching: false };
      selectChildTool = new SelectChildTool(sessionManager, apiOptions, mcpOptions);
    });

    it('should prevent child switching when disabled', async function() {
      const sessionId = sessionManager.createSession('test-user');
      const session = sessionManager.getSession(sessionId);
      
      try {
        await selectChildTool.execute({ childName: 'Sydney' }, session);
        throw new Error('Expected selectChild to throw error when switching is disabled');
      } catch (error) {
        expect(error.message).to.include('Child switching is not available');
        expect(error.message).to.include('child picker at the top of the app');
      }
    });

    it('should work normally when child switching is enabled', async function() {
      // Re-create tool with switching enabled
      const apiOptions = { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token' };
      const mcpOptions = { allowChildSwitching: true };
      const enabledSelectTool = new SelectChildTool(sessionManager, apiOptions, mcpOptions);
      
      const sessionId = sessionManager.createSession('test-user');
      sessionManager.updateSession(sessionId, { childrenCache: [{ childId: 'child-1', fullName: 'Sydney Example', preferredName: 'Sydney' }] });

      const answer = await enabledSelectTool.execute({ childName: 'Sydney' }, sessionManager.getSession(sessionId));
      expect(answer).to.include('Selected child: Sydney');
      expect(sessionManager.getSelectedChild(sessionId).childId).to.equal('child-1');
    });
  });
});
