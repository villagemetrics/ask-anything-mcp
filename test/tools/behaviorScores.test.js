import { expect } from 'chai';
import { transformBehaviorData } from '../../src/transformers/behaviorData.js';

describe('Behavior Scores Tool', function() {
  
  // Unit tests for transformer (mocked data)
  describe('Data Transformation', function() {
    it('should transform API response correctly', function() {
      const rawApiData = {
        date: '2025-08-30',
        goals: [
          { name: 'Maintained Safety', value: 3 },
          { name: 'Followed Directions', value: 2 },
          { name: 'Stayed Calm', value: 4 }
        ],
        journalEntries: [
          { content: 'Had a good day today with some challenges...' }
        ],
        trackingComplete: true
      };

      const result = transformBehaviorData(rawApiData, 'Sydney');

      expect(result.individualBehaviorGoalScores).to.deep.equal({
        'Maintained Safety': 3,
        'Followed Directions': 2, 
        'Stayed Calm': 4
      });
      expect(result.averageBehaviorScoreAcrossAllGoals).to.equal(3);
      expect(result.journalEntriesThisDate).to.equal(1);
    });

    it('should handle no goals gracefully', function() {
      const rawApiData = {
        date: '2025-08-30',
        goals: [],
        journalEntries: [],
        trackingComplete: false
      };

      const result = transformBehaviorData(rawApiData, 'Sydney');
      
      expect(result.individualBehaviorGoalScores).to.deep.equal({});
      expect(result.averageBehaviorScoreAcrossAllGoals).to.be.null;
    });
  });
});
