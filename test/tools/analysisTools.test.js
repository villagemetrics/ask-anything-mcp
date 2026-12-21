import { expect } from 'chai';
import { SessionManager } from '../../src/session/sessionManager.js';
import { GetOverviewAnalysisTool } from '../../src/tools/analysis/getOverviewAnalysis.js';
import { GetBehaviorAnalysisTool } from '../../src/tools/analysis/getBehaviorAnalysis.js';
import { GetMedicationAnalysisTool } from '../../src/tools/analysis/getMedicationAnalysis.js';
import { ListNotableJournalEntriesTool } from '../../src/tools/analysis/listNotableJournalEntries.js';
import { GetHashtagAnalysisTool } from '../../src/tools/analysis/getHashtagAnalysis.js';
import { GetMedicationDetailedAnalysisTool } from '../../src/tools/analysis/getMedicationDetailedAnalysis.js';

describe('Analysis Tools', function() {
  let sessionManager;
  let testSessionId;

  // Analysis tools
  let overviewAnalysisTool;
  let behaviorAnalysisTool;
  let medicationAnalysisTool;
  let medicationDetailedAnalysisTool;
  let listNotableJournalEntriesTool;
  let hashtagAnalysisTool;

  beforeEach(function() {
    sessionManager = new SessionManager();
    
    // Nothing here calls the API.
    const apiOptions = { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token' };
    
    // Initialize all analysis tools
    overviewAnalysisTool = new GetOverviewAnalysisTool(sessionManager, apiOptions);
    behaviorAnalysisTool = new GetBehaviorAnalysisTool(sessionManager, apiOptions);
    medicationAnalysisTool = new GetMedicationAnalysisTool(sessionManager, apiOptions);
    medicationDetailedAnalysisTool = new GetMedicationDetailedAnalysisTool(sessionManager, apiOptions);
    listNotableJournalEntriesTool = new ListNotableJournalEntriesTool(sessionManager, apiOptions);
    hashtagAnalysisTool = new GetHashtagAnalysisTool(sessionManager, apiOptions);
    
    // Create a test session
    testSessionId = sessionManager.createSession('test-user');
  });

  describe('Tool Definitions', function() {
    it('should have correct tool definitions for all analysis tools', function() {
      const definitions = [
        GetOverviewAnalysisTool.definition,
        GetBehaviorAnalysisTool.definition,
        GetMedicationAnalysisTool.definition,
        GetMedicationDetailedAnalysisTool.definition,
        ListNotableJournalEntriesTool.definition,
        GetHashtagAnalysisTool.definition
      ];

      definitions.forEach(def => {
        expect(def.name).to.exist;
        expect(def.description).to.exist;
        expect(def.inputSchema).to.exist;
        
        // Different tools have different required parameters
        if (def.name === 'get_medication_detailed_analysis') {
          // Medication detailed analysis requires cocktailId, not timeRange
          expect(def.inputSchema.properties.cocktailId).to.exist;
          expect(def.inputSchema.required).to.include('cocktailId');
        } else {
          // All other analysis tools require timeRange
          expect(def.inputSchema.properties.timeRange).to.exist;
          expect(def.inputSchema.required).to.include('timeRange');
        }
        
        // Hashtag analysis also requires hashtagType
        if (def.name === 'get_hashtag_analysis') {
          expect(def.inputSchema.properties.hashtagType).to.exist;
          expect(def.inputSchema.required).to.include('hashtagType');
        }
      });
    });

    it('should have unique tool names', function() {
      const names = [
        GetOverviewAnalysisTool.definition.name,
        GetBehaviorAnalysisTool.definition.name,
        GetMedicationAnalysisTool.definition.name,
        GetMedicationDetailedAnalysisTool.definition.name,
        ListNotableJournalEntriesTool.definition.name,
        GetHashtagAnalysisTool.definition.name
      ];

      const uniqueNames = new Set(names);
      expect(uniqueNames.size).to.equal(names.length);
    });
  });

  describe('Input Validation', function() {
    const tools = [
      { name: 'overview', tool: null },
      { name: 'behavior', tool: null },
      { name: 'medication', tool: null },
      { name: 'medication_details', tool: null },
      { name: 'journal', tool: null },
      { name: 'hashtag', tool: null }
    ];

    beforeEach(function() {
      tools[0].tool = overviewAnalysisTool;
      tools[1].tool = behaviorAnalysisTool;
      tools[2].tool = medicationAnalysisTool;
      tools[3].tool = medicationDetailedAnalysisTool;
      tools[4].tool = listNotableJournalEntriesTool;
      tools[5].tool = hashtagAnalysisTool;
    });

    tools.forEach(({ name, tool }, index) => {
      it(`${name} analysis should require child selection`, async function() {
        const session = { sessionId: testSessionId, userId: 'test-user' };
        const currentTool = tools[index].tool;
        
        try {
          let args;
          if (name === 'medication_details') {
            args = { cocktailId: 'test-cocktail-id' };
          } else {
            args = { timeRange: 'last_30_days' };
            // Hashtag analysis requires hashtagType parameter
            if (name === 'hashtag') {
              args.hashtagType = 'BehaviorConcept';
            }
          }
          await currentTool.execute(args, session);
          expect.fail(`${name} analysis should have thrown error for no child selected`);
        } catch (error) {
          expect(error.message).to.contain('No child selected');
        }
      });

      it(`${name} analysis should validate parameters`, async function() {
        const session = { sessionId: testSessionId, userId: 'test-user' };
        const currentTool = tools[index].tool;
        
        try {
          let args;
          if (name === 'medication_details') {
            // For detailed analysis, test missing cocktailId
            args = {};
          } else {
            // For other tools, test invalid time range
            args = { timeRange: 'invalid_range' };
            // Hashtag analysis requires hashtagType parameter
            if (name === 'hashtag') {
              args.hashtagType = 'BehaviorConcept';
            }
          }
          await currentTool.execute(args, session);
          expect.fail(`${name} analysis should have thrown error for invalid parameters`);
        } catch (error) {
          if (name === 'medication_details') {
            expect(error.message).to.contain('Cocktail ID is required');
          } else {
            expect(error.message).to.contain('Invalid time range');
          }
        }
      });
    });

    it('should validate hashtag type parameter for hashtag analysis', async function() {
      const session = { sessionId: testSessionId, userId: 'test-user' };
      
      try {
        await hashtagAnalysisTool.execute({ 
          hashtagType: 'InvalidType', 
          timeRange: 'last_30_days' 
        }, session);
        expect.fail('Hashtag analysis should have thrown error for invalid hashtag type');
      } catch (error) {
        expect(error.message).to.contain('Invalid hashtag type');
      }
    });

    it('should require hashtag type parameter for hashtag analysis', async function() {
      const session = { sessionId: testSessionId, userId: 'test-user' };
      
      try {
        await hashtagAnalysisTool.execute({ 
          timeRange: 'last_30_days' 
        }, session);
        expect.fail('Hashtag analysis should have thrown error for missing hashtag type');
      } catch (error) {
        expect(error.message).to.contain('Hashtag type is required');
      }
    });
  });
});
