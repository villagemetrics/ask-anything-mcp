// Two approvals using the hosted function at the same moment (AC-BOUNDARY-05). One function
// serves both, its selections and imports are kept in the real development table, and the
// stand-in API answers by credential alone, so an answer that crossed over would show here.
// hosted/test/live/hostedToolsLiveApi.js runs the same against the real API.
//
//   AWS_PROFILE=vmdev npm run test:hosted
import { expect } from 'chai';
import { startHostedStand } from './hostedStand.js';

const report = (subject, id) => ({
  ref: 1, senderAddress: 'rivera@lincoln.example', subject, arrivedAt: new Date(Date.now() - 3 * 86400000).toISOString().replace(/\.\d+Z/, 'Z'),
  internetMessageId: `<${id}@mail.lincoln.example>`
});
const additionOf = ({ senderAddress, subject, arrivedAt }, candidateHandle) =>
  ({ candidateHandle, senderAddress, senderName: 'Ms. Rivera', subject, arrivedAt, text: `About ${subject}.` });

describe('Hosted tools: two families at the same time', function () {
  this.timeout(60000);
  let stand;
  let lindsey;   // parent of Maya and Theo
  let sam;       // parent of Noah
  let alex;      // Maya's other parent, with an approval of their own
  let maya;
  let noah;

  const parents = [{ name: 'A Parent', address: 'parent@family.example' }];
  /** What the API answers for one family's child, unlike any other's. */
  const answersOf = (name, score) => ({
    'GET /v1/children/:childId/village': { village: [{ name: `Aunt of ${name}`, role: 'family', inviteStatus: 'accepted', journalEntryCount: score, joinedDate: '2026-01-02' }] },
    'GET /v1/children/:childId/analysis/last_30_days/users/village/overview': { analysisData: { overallBehavior: { averageScore: score, daysWithData: 9 } } },
    'POST /v1/children/:childId/journal/search': ({ body }) => ({ results: [{ document: { journalEntryId: `entry-of-${name}`, date: '2026-12-01', userName: `Parent of ${name}`, results: { shortTitle: `${name}: ${body.q}` } }, searchMetadata: { rawSnippet: name, searchScore: 0.5 } }], pagination: { total: 1 } })
  });

  before(async function () {
    stand = await startHostedStand();
    maya = { childId: stand.childId(), fullName: 'Maya Thompson', preferredName: 'Maya' };
    noah = { childId: stand.childId(), fullName: 'Noah Rivera', preferredName: 'Noah' };
    const theo = { childId: stand.childId(), fullName: 'Theo Thompson', preferredName: 'Theo' };
    const changes = { parentsAndGuardians: parents, allowChanges: true, timeZone: 'America/New_York' };
    lindsey = stand.family({ children: [maya, theo], ...changes });
    sam = stand.family({ children: [noah], ...changes });
    alex = stand.family({ children: [maya], ...changes });
    Object.assign(lindsey.answers, answersOf('Maya', 3.1));
    Object.assign(sam.answers, answersOf('Noah', 2.2));
  });

  after(() => stand?.stop());
  beforeEach(() => stand.forgetRequests());

  it('gives each family its own children, selection and answers, on both protocols', async function () {
    const [hers, theirs] = await Promise.all([[lindsey, 'Maya'], [sam, 'Noah']].map(([family, childName]) => stand.ask(family, 'select_child', { childName })));
    expect(hers).to.include('Maya').and.not.include('Noah');
    expect(theirs).to.include('Noah').and.not.include('Maya');
    // Neither can select the other's child, and trying changes no selection.
    expect(JSON.stringify(await stand.ask(sam, 'select_child', { childName: 'Maya' }))).to.not.include(maya.childId);

    // Each call is a new conversation, so what it works on comes from what is stored for the approval.
    const read = async (family, name, mode) => {
      const [children, village, overview, search] = await Promise.all([
        stand.ask(family, 'list_children', {}, mode),
        stand.ask(family, 'list_village_members', {}, mode),
        stand.ask(family, 'get_overview_analysis', { timeRange: 'last_30_days' }, mode),
        stand.ask(family, 'search_journal_entries', { query: 'break' }, mode)
      ]);
      return {
        children: children.children?.map(child => child.preferredName),
        village: [village.childName, village.members?.[0].name],
        overview: [overview.childName, overview.overallBehavior?.averageScore],
        search: [search.childName, search.results?.[0].journalEntryId, search.results?.[0].authorName]
      };
    };
    const expected = {
      Maya: { children: ['Maya', 'Theo'], village: ['Maya Thompson', 'Aunt of Maya'], overview: ['Maya Thompson', 3.1], search: ['Maya Thompson', 'entry-of-Maya', 'Parent of Maya'] },
      Noah: { children: ['Noah'], village: ['Noah Rivera', 'Aunt of Noah'], overview: ['Noah Rivera', 2.2], search: ['Noah Rivera', 'entry-of-Noah', 'Parent of Noah'] }
    };
    const rounds = [[lindsey, 'Maya', 'legacy'], [sam, 'Noah', 'auto'], [lindsey, 'Maya', 'auto'], [sam, 'Noah', 'legacy']];
    const answers = await Promise.all(rounds.map(([family, name, mode]) => read(family, name, mode)));
    rounds.forEach(([, name, mode], round) => expect(answers[round], `${name}, ${mode}`).to.deep.equal(expected[name]));

    // Nothing was even asked of the API about the other family's child.
    for (const [family, other] of [[lindsey, noah], [sam, maya]]) {
      const paths = stand.sent(family).map(request => request.path);
      expect(paths.length).to.be.greaterThan(8);
      expect(paths.filter(path => path.includes(other.childId))).to.deep.equal([]);
    }
  });

  it('keeps an import in progress to the approval that began it, even for another parent of the same child', async function () {
    const mail = report('Tuesday at school', 'tuesday');
    const started = await stand.ask(lindsey, 'begin_email_import', { childId: maya.childId });
    expect(started, JSON.stringify(started)).to.include({ started: true, child: 'Maya' });
    const checked = await stand.ask(lindsey, 'check_email_imports', { requestHandle: started.requestHandle, items: [mail] });
    const [{ candidateHandle }] = checked.results;
    const list = await stand.ask(lindsey, 'prepare_email_review', { requestHandle: started.requestHandle, candidateHandles: [candidateHandle] });
    expect(list.listHandle).to.be.a('string');

    const NOT_ACTIVE = 'Error: This import request is no longer active';
    const LIST_NOT_ACTIVE = 'Error: This review list is no longer active';
    const reasons = refusals => refusals.map(refusal => (typeof refusal === 'string' ? refusal.split('.')[0] : refusal));
    await Promise.all([[sam, noah], [alex, maya]].map(async ([other, { childId, preferredName }]) => {
      const withTheirHandles = mode => [
        stand.ask(other, 'check_email_imports', { requestHandle: started.requestHandle, items: [mail] }, mode),
        stand.ask(other, 'prepare_email_review', { requestHandle: started.requestHandle, candidateHandles: [candidateHandle] }, mode),
        stand.ask(other, 'add_email_journal_entries', { listHandle: list.listHandle, decision: 'approvedList', items: [additionOf(mail, candidateHandle)] }, mode)
      ];
      // With a child selected and nothing of its own under way.
      await stand.ask(other, 'select_child', { childName: preferredName });
      expect(reasons(await Promise.all(withTheirHandles('auto')))).to.deep.equal([NOT_ACTIVE, NOT_ACTIVE, LIST_NOT_ACTIVE]);

      // With an import and a list of its own, so only the handles are wrong.
      const own = await stand.ask(other, 'begin_email_import', { childId });
      const ownMail = report('Thursday at school', 'thursday');
      const ownCheck = await stand.ask(other, 'check_email_imports', { requestHandle: own.requestHandle, items: [ownMail] });
      const ownHandle = ownCheck.results[0].candidateHandle;
      const ownList = await stand.ask(other, 'prepare_email_review', { requestHandle: own.requestHandle, candidateHandles: [ownHandle] });
      const importsSent = () => stand.sent(other).filter(request => request.path.includes('/journal/email-imports')).length;
      const sentBefore = importsSent();
      for (const mode of ['legacy', 'auto']) {
        const refusals = await Promise.all([
          ...withTheirHandles(mode),
          stand.ask(other, 'prepare_email_review', { requestHandle: own.requestHandle, candidateHandles: [candidateHandle] }, mode),
          stand.ask(other, 'add_email_journal_entries', { listHandle: ownList.listHandle, decision: 'approvedList', items: [additionOf(mail, candidateHandle)] }, mode)
        ]);
        expect(reasons(refusals)).to.deep.equal([
          NOT_ACTIVE, NOT_ACTIVE, LIST_NOT_ACTIVE,
          'Error: The list names an email that check_email_imports did not return as new for this request',
          'Error: An item is not on this review list'
        ]);
        expect(JSON.stringify(refusals)).to.not.include('Tuesday').and.not.include('rivera@');
      }
      expect(importsSent(), 'nothing was asked of the API with the other approval\'s handles').to.equal(sentBefore);
    }));

    // All of that left the first import as it was: its email is added under its own approval.
    const added = await stand.ask(lindsey, 'add_email_journal_entries', { listHandle: list.listHandle, decision: 'approvedList', items: [additionOf(mail, candidateHandle)] });
    expect(added, JSON.stringify(added)).to.include({ child: 'Maya', added: 1, complete: true });
    expect(stand.sent(lindsey).filter(request => request.path.endsWith('/journal/email-imports')).map(request => request.body.subject)).to.deep.equal(['Tuesday at school']);
  });
});
