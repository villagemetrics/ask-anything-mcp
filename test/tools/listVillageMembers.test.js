import { expect } from 'chai';
import { SessionManager } from '../../src/session/sessionManager.js';
import { ListVillageMembersTool } from '../../src/tools/session/listVillageMembers.js';

describe('List Village Members Tool', function() {
  
  // Unit tests for data transformation
  describe('Data Transformation', function() {
    let tool;
    
    beforeEach(function() {
      const sessionManager = new SessionManager();
      tool = new ListVillageMembersTool(sessionManager, { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token' });
    });

    it('should transform API response correctly with all member data', function() {
      const mockApiResponse = {
        members: [
          {
            name: 'Alice Smith',
            role: 'Parent',
            inviteStatus: 'accepted',
            journalEntryCount: 45,
            joinedDate: '2024-01-15',
            activitySummary: {
              lastActiveDate: '2025-09-13',
              daysSinceLastActivity: 1,
              totalDaysActive: 120
            }
          },
          {
            name: 'Bob Johnson',
            role: 'Therapist',
            inviteStatus: 'accepted',
            journalEntryCount: 23,
            joinedDate: '2024-03-20'
          },
          {
            fullName: 'Carol Wilson',
            caregiverType: 'Grandparent',
            inviteStatus: 'pending',
            journalEntryCount: 0,
            invitationDetails: {
              sentDate: '2025-09-01',
              expirationDate: '2025-09-15',
              isExpired: false
            }
          }
        ]
      };

      const result = tool.transformVillageMembers(mockApiResponse, 'Test Child', true);
      
      expect(result).to.have.property('childName', 'Test Child');
      expect(result).to.have.property('totalMembers', 3);
      expect(result).to.have.property('statusSummary');
      expect(result.statusSummary).to.deep.equal({ accepted: 2, pending: 1 });
      
      expect(result.members).to.have.length(3);
      
      // Check first member (should be sorted by status then journal count)
      const alice = result.members[0];
      expect(alice.name).to.equal('Alice Smith');
      expect(alice.role).to.equal('Parent');
      expect(alice.status).to.equal('accepted');
      expect(alice.journalEntryCount).to.equal(45);
      expect(alice.activitySummary).to.exist;
      expect(alice.activitySummary.lastActiveDate).to.equal('2025-09-13');
      
      // Check member with different field names
      const carol = result.members.find(m => m.name === 'Carol Wilson');
      expect(carol.role).to.equal('Grandparent');
      expect(carol.status).to.equal('pending');
      expect(carol.invitationDetails).to.exist;
      expect(carol.invitationDetails.sentDate).to.equal('2025-09-01');
      expect(carol.invitationDetails.isExpired).to.be.false;
    });

    it('should handle empty members list', function() {
      const mockApiResponse = { members: [] };
      
      const result = tool.transformVillageMembers(mockApiResponse, 'Test Child', true);
      
      expect(result.childName).to.equal('Test Child');
      expect(result.totalMembers).to.equal(0);
      expect(result.members).to.be.empty;
      expect(result.message).to.equal('Found 0 village members for Test Child. 0 accepted, 0 pending invitations, 0 expired invitations.');
    });

    it('should sort members by status and activity', function() {
      const mockApiResponse = {
        members: [
          { name: 'Expired User', inviteStatus: 'expired', journalEntryCount: 10 },
          { name: 'Pending User', inviteStatus: 'pending', journalEntryCount: 0 },
          { name: 'Low Activity', inviteStatus: 'accepted', journalEntryCount: 5 },
          { name: 'High Activity', inviteStatus: 'accepted', journalEntryCount: 50 },
          { name: 'Another Pending', inviteStatus: 'pending', journalEntryCount: 2 }
        ]
      };

      const result = tool.transformVillageMembers(mockApiResponse, 'Test Child', false);
      
      // Should be sorted: accepted (by journal count desc), pending (by journal count desc), expired
      expect(result.members[0].name).to.equal('High Activity');
      expect(result.members[1].name).to.equal('Low Activity');
      expect(result.members[2].name).to.equal('Another Pending');
      expect(result.members[3].name).to.equal('Pending User');
      expect(result.members[4].name).to.equal('Expired User');
    });

    it('should handle missing invitation details when includeInvitationDetails is false', function() {
      const mockApiResponse = {
        members: [
          {
            name: 'Test User',
            inviteStatus: 'pending',
            invitationDetails: {
              sentDate: '2025-09-01',
              expirationDate: '2025-09-15'
            }
          }
        ]
      };

      const result = tool.transformVillageMembers(mockApiResponse, 'Test Child', false);
      
      expect(result.members[0]).to.not.have.property('invitationDetails');
    });

    it('should generate correct status summary message', function() {
      const mockApiResponse = {
        members: [
          { name: 'Accepted 1', inviteStatus: 'accepted' },
          { name: 'Accepted 2', inviteStatus: 'accepted' },
          { name: 'Pending 1', inviteStatus: 'pending' },
          { name: 'Expired 1', inviteStatus: 'expired' }
        ]
      };

      const result = tool.transformVillageMembers(mockApiResponse, 'Test Child', false);
      
      expect(result.message).to.equal('Found 4 village members for Test Child. 2 accepted, 1 pending invitations, 1 expired invitations.');
    });
  });
});
