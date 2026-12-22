// What two calls on one review list report when the import ends between them, with the import kept
// in the real development table (AC-IMPORT-04). test/emailImport/importTools.test.js covers every
// such overlap over rows in memory; this proves DynamoDB keeps what those reports are read from.
// The API is the stand-in from test/emailImport/fakeImportApi.js.
//
//   AWS_PROFILE=vmdev npm run test:hosted
import { expect } from 'chai';
import { CONNECTION_ENDED_MESSAGE } from '../../src/clients/vmApiClient.js';
import { SessionManager } from '../../src/session/sessionManager.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { muteToolLogs } from '../../src/utils/logger.js';
import { FakeImportApi } from '../../test/emailImport/fakeImportApi.js';
import { createImportRows } from '../src/importRows.js';
import { developmentTable } from './hostedStand.js';

const TOKEN_OPTIONS = { tokenType: 'delegated', delegatedToken: 'vmc_dt_synthetic', apiBaseUrl: 'https://api.example.test' };

describe('Hosted tools: two calls that overlap on one review list', function () {
  this.timeout(60000);
  let table;
  before(() => { muteToolLogs(); table = developmentTable(); });
  after(() => table?.clear());

  const ENDINGS = [
    ['the approval ends', { status: 401, data: { error: 'Invalid or expired token' } }, CONNECTION_ENDED_MESSAGE],
    ['the permission is turned off', { status: 403, data: { code: 'MCP_CHANGES_DISABLED' } }, 'Turn on "Let Claude make changes" in AI Tool Access in the VillageMetrics app, then ask again.'],
    ['the person is no longer a parent', { status: 403, data: { code: 'MCP_CHILD_ACCESS_DENIED' } }, 'Only a parent or guardian of Maya can import email for them.']
  ];

  for (const [ending, refusal, message] of ENDINGS) {
    it(`AC-IMPORT-04: reports the other call's save and its unconfirmed email when ${ending}`, async function () {
      const childId = table.id('child');
      const connectionId = table.id('connection');
      const fake = new FakeImportApi({ childId, parentsAndGuardians: [{ name: 'A Parent', address: 'parent@family.example' }] });
      const rows = createImportRows({ tableName: table.name, client: table.documents });

      /** One request's tools, as the hosted function builds them. */
      const invocation = async () => {
        const sessions = new SessionManager();
        const select = sessions.setSelectedChild.bind(sessions);
        sessions.setSelectedChild = async (sessionId, child, name) => { await table.select(connectionId, child); return select(sessionId, child, name); };
        const registry = new ToolRegistry(sessions, TOKEN_OPTIONS);
        await registry.registerEmailImportTools({
          rows, grant: { connectionId, allowChanges: true, permissionVersion: 'pv-1', timeZone: 'America/New_York' }, sleep: async () => {}
        });
        fake.install(registry.toolInstances.emailImport[0].context.apiClient);
        const sessionId = sessions.createSession('synthetic-user');
        sessions.updateSession(sessionId, { selectedChildId: childId, selectedChildName: 'Maya Thompson', childrenCache: fake.children });
        return (name, args) => registry.executeTool(name, args, sessionId);
      };
      const [mine, theirs] = await Promise.all([invocation(), invocation()]);

      const mail = [1, 2, 3, 4].map(day => ({
        ref: day, senderAddress: 'rivera@lincoln.example', subject: `Day ${day}`, internetMessageId: `<day-${day}@mail.lincoln.example>`,
        arrivedAt: new Date(Date.now() - day * 86400000).toISOString().replace(/\.\d+Z/, 'Z')
      }));
      const { requestHandle } = await mine('begin_email_import', { childId });
      const handles = (await mine('check_email_imports', { requestHandle, items: mail })).results.map(result => result.candidateHandle);
      const { listHandle } = await mine('prepare_email_review', { requestHandle, candidateHandles: handles });
      const items = mail.map(({ senderAddress, subject, arrivedAt }, index) =>
        ({ candidateHandle: handles[index], senderAddress, senderName: 'Ms. Rivera', subject, arrivedAt, text: `About day ${index + 1}.` }));
      const add = (call, sent) => call('add_email_journal_entries', { listHandle, decision: 'approvedList', items: sent });

      // While this call's first email is on its way, the other saves the second and gets no answer
      // about the fourth. Then VillageMetrics refuses this call.
      let other;
      fake.script('add', async () => {
        fake.script('add', undefined, 'no_reply', 'no_reply', 'no_reply');
        other = await add(theirs, [items[1], items[3]]);
        return refusal;
      });
      const ended = await add(mine, items.slice(0, 3));
      expect(other.results.map(item => item.outcome)).to.deep.equal(['added', 'uncertain']);
      expect(ended.results.map(item => [item.outcome, item.alreadyReported])).to.deep.equal([['failed', undefined], ['added', true], ['not_attempted', undefined]]);
      expect(ended).to.include({ ended: true, message, added: 0, failed: 1, notAttempted: 1, complete: false });
      expect(ended.earlierOutcomes).to.deep.equal({ uncertain: [{ candidateHandle: handles[3], saved: 'unknown' }] });

      // A later call with that list learns nothing more, and sends nothing.
      const sent = fake.requestsTo('add').length;
      let refused;
      try { await add(theirs, [items[2]]); } catch (error) { refused = error; }
      expect(refused?.message).to.include('This review list is no longer active');
      expect(fake.requestsTo('add')).to.have.length(sent);
    });
  }
});
