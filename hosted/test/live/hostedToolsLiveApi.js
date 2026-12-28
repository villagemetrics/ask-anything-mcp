// The hosted tools function against the real VillageMetrics API and the development tables.
//
//   export AWS_PROFILE=vmdev
//   VM_API_CHECKOUT=../api npm run test:hosted-live
//
// The function's handler is called with requests shaped as the load balancer sends them, by
// the MCP SDK's own client standing in for Claude, on both protocol revisions. The API is
// loaded from a checkout beside this one and served in this process (test/live/localApi.js),
// so this runs against a branch before it is deployed anywhere. Each parent here is a
// throwaway @test.com account that signs in and approves Claude through the API's real
// connect pages; every child is a test child and is erased at the end.
//
// It is not part of `npm test` or `npm run test:hosted`: it needs the API checkout, the
// product-docs checkout beside it (VM_PRODUCT_DOCS_CHECKOUT when it is somewhere else), AWS
// credentials for development and openssl. No test stands in for Claude itself: which
// handshake Claude sends, and what it shows a parent when its renewal is refused, are seen
// only when someone connects the real Claude.
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DeleteCommand, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ToolRegistry } from '../../../src/tools/registry.js';
import { SessionManager } from '../../../src/session/sessionManager.js';
import { EMAIL_IMPORT_TOOL_NAMES } from '../../../src/emailImport/index.js';
import { createSelectionStore, IDLE_SECONDS } from '../../src/selectionStore.js';
import { MAX_MESSAGE_BYTES } from '../../src/config.js';
import { TIMEOUT_MESSAGE, TOO_LARGE_MESSAGE } from '../../src/toolServer.js';
import { albEvent, rpc, header, ToolError } from '../claudeStandIn.js';
import { DEVICE_INSTRUCTION } from '../deviceInstruction.js';
import { hostedLive, TABLE } from './hostedLiveHarness.js';

const ENDED = 'This VillageMetrics connection has ended. Choose Connect again in Claude.';
const NO_CHILD = 'No child selected. Please use the "select_child" tool first.';
const PACKAGE_TOOLS = new ToolRegistry(new SessionManager(), { tokenType: 'mcp', mcpToken: 'synthetic-not-a-token' }).getToolDefinitions();
const REPORT_TOOLS = ['get_report_guide', 'read_journal_entries', 'get_day_scores', 'get_medicine_history', 'check_comparisons'];
const ERAS = [['legacy', 'the earlier protocol'], ['auto', 'the 2026-07-28 protocol']];

describe('Hosted tools against the real API', function () {
  this.timeout(180000);

  let live;            // the API in this process and the function in front of it (hostedLiveHarness.js)
  let api;             // the API, served in this process
  let connectSite;     // the API's own helper that signs a parent in and approves Claude
  let secrets;         // the API's credential hashing, to find a credential's stored row
  let config;
  let agent;           // trusts this run's certificate for the API
  let documents;       // DynamoDB, for stored selection state
  let lindsey;         // parent of Maya and Theo; only helps care for Noah
  let sam;             // parent of Noah, in another family
  let mayaId;
  let theoId;
  let noahId;
  let mayaEntryId;
  let noahEntryId;
  let apiRequests;     // every request the API received: { method, path, authorization, body }
  let logged;          // every request record the function wrote

  // The API's date-based lookup searches backward from its local calendar date.
  const today = new Intl.DateTimeFormat('en-CA').format(new Date());
  const MAYA_NOTE = `Maya asked for a break in the calm corner ${randomUUID()}`;
  const NOAH_NOTE = `Noah finished his worksheet with the visual timer ${randomUUID()}`;

  const as = (user, call) => api.as(user, call);
  const app = () => api.request(api.server);
  const ok = (response, status = 200) => api.ok(response, status);
  const dataRequests = () => live.dataRequests();
  const hostedHandler = options => live.hostedHandler(options);
  const connect = (user, client) => live.connect(user, client);
  const claude = (tokens, mode, through) => live.claude(tokens, mode, through);
  /** One tool call as a new conversation: the answer text, or `Error: …` as Claude would be shown it. */
  const ask = (tokens, name, args, mode, through) => live.ask(tokens, name, args, mode, through);
  const post = (tokens, body, through) => live.post(tokens, body, through);
  const challenge = response => header(response, 'www-authenticate');
  const CHALLENGE = () => `Bearer resource_metadata="${config.resourceMetadataUrl}"`;

  const pointerKey = connectionId => ({ partition: `connection#${connectionId}`, item: 'selection' });
  const selectionKey = (childId, connectionId) => ({ partition: `child#${childId}`, item: `connection#${connectionId}#selection` });
  const stored = Key => live.stored(Key);
  const setExpiry = (Key, expiresAt) => documents.send(new UpdateCommand({
    TableName: TABLE, Key, UpdateExpression: 'SET expiresAt = :expiresAt', ExpressionAttributeValues: { ':expiresAt': expiresAt }
  }));
  const connectionIdOf = user => live.connectionIdOf(user);
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  async function addJournalEntry(parent, childId, text) {
    const journalEntryId = `journal_entry_${randomUUID()}`;
    ok(await as(parent, app().post(`/v1/children/${childId}/track-data/journal-entries`))
      .send({ date: today, entryType: 'text', text, journalEntryId }), 201);
    return journalEntryId;
  }

  // The journal list is read from the child's feed, which the journal worker writes once it has
  // analysed an entry. The worker does not run here, so the feed entry is written as it would be for
  // one the parent marked two days back: ordered by that moment, and filed under today.
  async function addFeedEntry(parent, childId, journalEntryId, summary) {
    const epoch = Math.floor(Date.now() / 1000) - 2 * 86400;
    const [year, month, day] = today.split('-');
    await api.apiRequire('./utils/s3Utils').putJsonObject(
      `children/${childId}/feed/${year}/${month}/${day}/${epoch}_journalentry_${parent.userId}.json`,
      { type: 'journalentry', epoch, childId, userId: parent.userId, userName: 'Test Parent', caregiverType: 'parentGuardian',
        journalEntryId, shortTitle: 'A note from today', summary, isTestData: true },
      true
    );
  }

  // The analysis worker does not run here either: what it would write for Noah is written here.
  const NOAH_AVERAGE = 3.17;
  async function addAnalysis(childId) {
    await api.apiRequire('./utils/s3Utils').putJsonObject(
      `analysis-results/children/${childId}/date-range-metadata.json`,
      { recentDailyActivity: { endDate: `${today}T00:00:00Z`, dailyEntries: [{ date: today, journalEntryCount: 1 }] },
        dateRanges: { 0: { type: 'last_7_days', valid: true, dataQuality: { journalEntryCount: 1, daysWithEntries: 1, coveragePercent: 14.3 } } }, isTestData: true },
      true
    );
    await api.apiRequire('./utils/s3Utils').putJsonObject(
      `analysis-results/children/${childId}/last_30_days/users/village/overview/analysis.json`,
      { analysisData: { overallBehavior: { averageScore: NOAH_AVERAGE, previousPeriodScore: 2.9, scoreChange: 0.27, daysWithData: 11 },
        behaviorByDayOfWeek: [{ day: 'Monday', score: 3.4 }, { day: 'Tuesday', score: 2.8 }] }, isTestData: true },
      true
    );
  }

  const access = async user => {
    const response = await as(user, app().get('/v1/ai-tool-access'));
    ok(response);
    return response;
  };
  const disconnect = async user => ok(await as(user, app().delete('/v1/ai-tool-access/assistants/claude')).set('If-Match', (await access(user)).headers.etag));
  const setAllowed = async (user, allowed) => ok(await as(user, app().put('/v1/ai-tool-access')).set('If-Match', (await access(user)).headers.etag).send({ allowed }));

  before(async function () {
    live = await hostedLive();
    ({ api, connectSite, secrets, config, agent, documents, apiRequests, logged } = live);

    [lindsey, sam] = await Promise.all([api.registerUser(), api.registerUser()]);
    [mayaId, theoId, noahId] = await Promise.all([
      api.createChild(lindsey, 'Maya Thompson', 'Maya'),
      api.createChild(lindsey, 'Theo Thompson', 'Theo'),
      api.createChild(sam, 'Noah Rivera', 'Noah')
    ]);
    // Lindsey helps care for Noah. She is not his parent or guardian.
    await api.joinVillage(sam, noahId, lindsey, 'therapistAba', 'Lindsey Thompson');
    [mayaEntryId, noahEntryId] = await Promise.all([
      addJournalEntry(lindsey, mayaId, MAYA_NOTE),
      addJournalEntry(sam, noahId, NOAH_NOTE)
    ]);
    await Promise.all([addFeedEntry(lindsey, mayaId, mayaEntryId, MAYA_NOTE), addFeedEntry(sam, noahId, noahEntryId, NOAH_NOTE), addAnalysis(noahId)]);
  });

  beforeEach(function () {
    live.reset();
  });

  after(async function () {
    if (!api) return;
    for (const [parent, childId] of [[lindsey, mayaId], [lindsey, theoId], [sam, noahId]]) {
      if (childId) await api.eraseChild(parent, childId);
    }
  });

  it('keeps the same list of API calls as the API allows a hosted request', function () {
    const mine = readFileSync(new URL('../../api-calls.json', import.meta.url), 'utf8');
    const theirs = readFileSync(`${process.env.VM_API_CHECKOUT}/test/fixtures/hosted-tool-api-calls.json`, 'utf8');
    expect(mine).to.equal(theirs);
  });

  describe('before a parent has approved', function () {
    it('answers every request with only the address of the sign-in, and asks the API for nothing', async function () {
      const requests = [
        rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude', version: '1' } }),
        rpc('server/discover'),
        rpc('tools/list'),
        rpc('tools/call', { name: 'list_children', arguments: {} })
      ];
      for (const body of requests) {
        const response = await post(null, body);
        expect(response.statusCode).to.equal(401);
        expect(challenge(response)).to.equal(CHALLENGE());
        expect(JSON.parse(response.body)).to.deep.equal({ error: 'unauthorized' });
      }
      expect(apiRequests).to.deep.equal([]);

      // The address in the challenge is all Claude needs to find the sign-in: no secret, nothing installed.
      const metadata = ok(await connectSite.site(api.server).get(new URL(config.resourceMetadataUrl).pathname));
      expect(metadata.resource).to.equal(config.resource);
      expect(metadata.authorization_servers).to.deep.equal([config.connectBaseUrl]);
    });

    it('answers a credential nobody was issued with invalid_token, no description and no family data', async function () {
      const made = { access_token: secrets.newSecret(secrets.PREFIX.access) };
      for (const body of [rpc('tools/list'), rpc('tools/call', { name: 'list_children', arguments: {} })]) {
        const response = await post(made, body);
        expect(response.statusCode).to.equal(401);
        expect(challenge(response)).to.equal(`${CHALLENGE()}, error="invalid_token"`);
        expect(JSON.parse(response.body)).to.deep.equal({ error: 'invalid_token' });
      }
      expect(dataRequests()).to.deep.equal([]);
    });
  });

  describe('once a parent has approved Claude', function () {
    let lindseys;    // Claude's credentials for Lindsey's approval
    let sams;

    before(async function () {
      [lindseys, sams] = await Promise.all([connect(lindsey), connect(sam)]);
    });

    for (const [mode, protocol] of ERAS) {
      it(`answers every tool from real data, inside the size limit, on ${protocol}`, async function () {
        // A selection belongs to the approval, so the one the other protocol's run made is cleared.
        await documents.send(new DeleteCommand({ TableName: TABLE, Key: pointerKey(await connectionIdOf(sam)) }));
        const hosted = await claude(sams, mode);
        // The package's own tools, unchanged, then email import, then the report tools.
        const offered = await hosted.tools();
        expect(offered.slice(0, PACKAGE_TOOLS.length)).to.deep.equal(PACKAGE_TOOLS);
        expect(offered.slice(PACKAGE_TOOLS.length).map(tool => tool.name)).to.deep.equal([...EMAIL_IMPORT_TOOL_NAMES, ...REPORT_TOOLS]);
        expect(JSON.stringify(await hosted.tools())).to.not.match(DEVICE_INSTRUCTION);

        const month = { timeRange: 'last_30_days' };
        const requests = [
          ['list_children', {}],
          ['get_date_range_metadata', {}, 'no_child_yet'],
          ['select_child', { childName: 'Noah' }],
          ['list_village_members', {}],
          ['list_village_members', { includeInvitationDetails: true }, 'village_with_invitations'],
          ['get_behavior_scores', { date: today }],
          ['get_date_range_metadata', {}],
          ['list_journal_entries', { timeRange: 'last_7_days' }],
          ['search_journal_entries', { query: 'worksheet with the visual timer', limit: 5 }],
          ['get_journal_entry', { journalEntryId: noahEntryId }],
          ['get_journal_entry_analysis', { journalEntryId: noahEntryId }],
          ['get_journal_entry', { journalEntryId: `journal_entry_${randomUUID()}` }, 'missing_entry'],
          ['get_overview_analysis', month],
          ['get_behavior_analysis', month],
          ['get_medication_analysis', month],
          ['get_medication_detailed_analysis', { cocktailId: 'cocktail_none', ...month }],
          ['list_notable_journal_entries', month],
          ['get_hashtag_analysis', { hashtagType: 'Emotion', ...month }],
          ['get_product_help', { section: 'ai-tools-integration' }],
          ['get_version_info', {}],
          ['select_child', { childName: 'Nobody By This Name' }, 'no_such_child']
        ];
        const answers = {};
        for (const [name, args, label = name] of requests) {
          logged.length = 0;
          let fromHosted;
          try {
            fromHosted = await hosted.call(name, args);
          } catch (error) {
            if (!(error instanceof ToolError)) throw error;
            fromHosted = error.message;
          }
          answers[label] = fromHosted;
          // Only the two calls made to be refused are refused.
          if (!['no_child_yet', 'no_such_child'].includes(label)) expect(fromHosted, label).to.not.match(/^Error|Access denied/);
          // The complete response as the load balancer receives it stays inside its limit.
          expect(logged).to.have.length(1);
          expect(logged[0]).to.include({ status: 200, tool: name, era: mode === 'legacy' ? 'legacy' : 'modern' });
          expect(logged[0].responseBytes).to.be.at.most(MAX_MESSAGE_BYTES);
          // Nothing sends a parent to their own computer. The help tool answers from the published
          // documentation site, so the article as it will be published is checked below.
          if (name !== 'get_product_help') expect(fromHosted, name).to.not.match(DEVICE_INSTRUCTION);
        }
        // The answers are about real data.
        expect(JSON.parse(answers.list_children).children.map(child => child.fullName)).to.deep.equal(['Noah Rivera']);
        expect(answers.list_journal_entries).to.include(NOAH_NOTE).and.include(noahEntryId);
        const listed = JSON.parse(answers.list_journal_entries);
        expect(listed).to.include({ totalResults: 1, showing: 1, hasMore: false });
        expect(listed.results[0].date).to.equal(today).and.equal(JSON.parse(answers.get_journal_entry).date);
        expect(answers.search_journal_entries).to.be.a('string').and.not.be.empty;
        expect(answers.get_journal_entry).to.include(NOAH_NOTE);
        expect(answers.get_journal_entry_analysis).to.include(noahEntryId);
        expect(answers.no_child_yet).to.equal(`Error: ${NO_CHILD}`);
        expect(answers.no_such_child).to.match(/^Error: Child "Nobody By This Name" not found/);
        expect(JSON.parse(answers.get_date_range_metadata).availablePeriods.last_7_days.journalEntryCount).to.equal(1);
        expect(answers.missing_entry).to.include('Journal entry not found');
        expect(JSON.parse(answers.get_overview_analysis).overallBehavior).to.include({ averageScore: NOAH_AVERAGE, daysWithData: 11 });
        expect(JSON.parse(answers.get_overview_analysis).behaviorByDayOfWeek).to.deep.equal([{ day: 'Monday', score: 3.4 }, { day: 'Tuesday', score: 2.8 }]);
        expect(JSON.parse(answers.list_village_members).members.map(member => member.role).sort()).to.deep.equal(['parentGuardian', 'therapistAba']);
        expect(answers.get_product_help.length).to.be.greaterThan(500);
        expect(JSON.parse(answers.get_version_info)).to.have.keys(['name', 'version']);

        const feedback = JSON.parse(await hosted.call('submit_product_feedback', { feedbackText: `Hosted tools check ${randomUUID()}`, source: 'general' }));
        expect(feedback.success).to.equal(true);
        await hosted.close();
      });
    }

    it('counts a search result\'s days from today in the approval\'s time zone, and gives no count while the approval has none (AC-TOOLS-01)', async function () {
      // A zone whose date is not the UTC date at this moment, so a count from the function's own clock would differ.
      const zone = new Date().getUTCHours() >= 10 ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago';
      const dateThere = daysBack => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(Date.now() - daysBack * 86400000));
      // The search index is not built for this test's entries, so the API's answer to the search is given in its place.
      live.intercept = request => (request.url.split('?')[0] === `/v1/children/${noahId}/journal/search`
        ? { status: 200, body: { results: [0, 1, 9].map(daysBack => ({ document: { journalEntryId: `journal_entry_${daysBack}`, date: dateThere(daysBack) } })) } }
        : undefined);
      const daysAgo = async tokens => {
        const hosted = await claude(tokens, 'auto');
        try {
          await hosted.call('select_child', { childName: 'Noah' });
          return JSON.parse(await hosted.call('search_journal_entries', { query: 'visual timer' })).results.map(result => result.daysAgo);
        } finally {
          await hosted.close();
        }
      };
      // Sam approved without a time zone: no count, never one from the server's date.
      expect(await daysAgo(sams)).to.deep.equal([null, null, null]);
      sams = await live.connect(sam, undefined, { timeZone: zone });
      expect(await daysAgo(sams)).to.deep.equal([0, 1, 9]);
    });

    it('tells a parent to add one address in Claude, sign in and approve, and nothing to install, in the help article the help tool serves', function () {
      const docs = process.env.VM_PRODUCT_DOCS_CHECKOUT || `${process.env.VM_API_CHECKOUT}/../product-docs`;
      const article = readFileSync(`${docs}/docs/ai-tools-integration.md`, 'utf8');
      expect(article).to.not.match(DEVICE_INSTRUCTION);
      expect(article).to.not.match(/vm_mcp_|access token|generate a token/i);
      expect(article).to.include('https://connect.villagemetrics.com/mcp');
      expect(article).to.include('Sign in to Village Metrics').and.include('Choose **Allow**');
      // ChatGPT is not available yet, and nothing says it never will be (AC-TELL-03).
      expect(article).to.include("**ChatGPT** isn't available yet").and.not.match(/ChatGPT[^.]*\b(never|won't|will not)\b/i);
      // Claude Code shares a subscription's connection. A different account can keep the first.
      expect(article).to.include('same Claude subscription in both places, add the address on claude.ai only');
      expect(article).to.include('different account or sign in to Claude Code without a Claude subscription, add the address in Claude Code');
      expect(article).to.include('tick the box to keep your earlier connections')
        .and.include('**Disconnect** ends access for all your connected Claude accounts at once');
    });

    it('shows Claude nothing more about the people in a village than names and roles', async function () {
      const hosted = JSON.parse(await ask(sams, 'list_village_members', { includeInvitationDetails: true }));
      expect(hosted.members.map(member => member.role).sort()).to.deep.equal(['parentGuardian', 'therapistAba']);
      // No contact address of anyone, at any depth.
      expect(JSON.stringify(hosted)).to.not.include(lindsey.email).and.not.include(sam.email).and.not.match(/@test\.com/);
    });

    it('never sends Claude\'s credential anywhere but the exchange, and reads with a credential of the request', async function () {
      await ask(sams, 'list_village_members');
      const exchanges = apiRequests.filter(request => request.path === '/v1/assistant-connection/exchange');
      expect(exchanges.length).to.be.greaterThan(0);
      expect(exchanges.every(request => request.authorization.startsWith('Basic '))).to.equal(true);
      expect(dataRequests().length).to.be.greaterThan(0);
      for (const request of dataRequests()) {
        expect(request.authorization).to.match(/^Bearer vmc_dt_/);
        expect(request.authorization).to.not.include(sams.access_token);
      }
      // What the function wrote about these requests names nobody and repeats nothing.
      const written = JSON.stringify(logged);
      for (const secret of [sams.access_token, live.EXCHANGE_SECRET, sam.userId, sam.email, noahId, 'Noah', 'Lindsey', 'vmc_dt_']) {
        expect(written).to.not.include(secret);
      }
    });

    describe('one family beside another', function () {
      it('lists, selects and reads only the children a person is a parent or guardian of', async function () {
        const children = JSON.parse(await ask(lindseys, 'list_children'));
        expect(children.children.map(child => child.fullName).sort()).to.deep.equal(['Maya Thompson', 'Theo Thompson']);
        expect(children).to.include({ totalCount: 2, parentCount: 2, caregiverCount: 0 });
        // Noah, whom she only helps care for, is not there by any name, and cannot be selected.
        expect(JSON.stringify(children)).to.not.match(/Noah|Rivera/);
        const refused = await ask(lindseys, 'select_child', { childName: 'Noah' });
        expect(refused).to.equal('Error: Child "Noah" not found. You have access to 2 children. Use "list_children" to see available options.');
      });

      it('never uses a stored selection that names a child the person only helps care for', async function () {
        const connectionId = await connectionIdOf(lindsey);
        const selectionRevision = `forged-${randomUUID()}`;
        const row = { selectionRevision, expiresAt: nowSeconds() + IDLE_SECONDS, schemaVersion: 1, isTestData: true };
        await documents.send(new PutCommand({ TableName: TABLE, Item: { ...pointerKey(connectionId), ...row } }));
        await documents.send(new PutCommand({ TableName: TABLE, Item: { ...selectionKey(noahId, connectionId), ...row } }));

        expect(await ask(lindseys, 'list_journal_entries', { timeRange: 'last_7_days' })).to.equal(`Error: ${NO_CHILD}`);
        expect(dataRequests().some(request => request.path.includes(noahId))).to.equal(false);
        // The pointer led nowhere she may go, so it is gone.
        expect(await stored(pointerKey(connectionId))).to.equal(null);
      });

      it('keeps each family\'s selection and answers apart while both use Claude at once', async function () {
        const [hers, his] = await Promise.all([claude(lindseys, 'legacy'), claude(sams, 'auto')]);
        await Promise.all([hers.call('select_child', { childName: 'Maya' }), his.call('select_child', { childName: 'Noah' })]);

        const rounds = Array.from({ length: 6 }, (_, round) => round);
        const answers = await Promise.all(rounds.flatMap(round => [
          hers.call('list_children').then(text => ['hers', text]),
          his.call('list_children').then(text => ['his', text]),
          hers.call('list_journal_entries', { timeRange: 'last_7_days' }).then(text => ['hers', text]),
          his.call('list_journal_entries', { timeRange: 'last_7_days' }).then(text => ['his', text]),
          ask(lindseys, 'list_village_members', {}, round % 2 ? 'auto' : 'legacy').then(text => ['hers', text]),
          ask(sams, 'get_journal_entry', { journalEntryId: noahEntryId }, round % 2 ? 'legacy' : 'auto').then(text => ['his', text])
        ]).concat([
          // She changes her selection, from two conversations at once, while he reads; his stays where he put it.
          ...['legacy', 'auto'].map(async mode => {
            let text;
            for (const childName of ['Theo', 'Maya', 'Theo', 'Maya']) text = await ask(lindseys, 'select_child', { childName }, mode);
            return ['hers', text];
          })
        ]));
        for (const [whose, text] of answers) {
          expect(text).to.not.match(/^Error/);
          if (whose === 'hers') expect(text).to.not.match(/Noah|Rivera/).and.not.include(NOAH_NOTE);
          else expect(text).to.not.match(/Maya|Theo|Thompson Family/).and.not.include(MAYA_NOTE);
        }
        expect(answers.filter(([whose, text]) => whose === 'hers' && text.includes(MAYA_NOTE)).length).to.be.greaterThan(0);
        expect(answers.filter(([whose, text]) => whose === 'his' && text.includes(NOAH_NOTE)).length).to.be.greaterThan(0);

        // Afterwards each approval still has its own child selected, in a new conversation too.
        expect(await ask(lindseys, 'list_journal_entries', { timeRange: 'last_7_days' }, 'auto')).to.include(MAYA_NOTE);
        expect(await ask(sams, 'list_journal_entries', { timeRange: 'last_7_days' }, 'legacy')).to.include(NOAH_NOTE);
        // The other family's entry, asked for by its ID, is answered exactly as an entry that does not exist.
        expect(JSON.parse(await ask(lindseys, 'get_journal_entry', { journalEntryId: noahEntryId }))).to.deep.equal({ error: 'Journal entry not found' });
        await Promise.all([hers.close(), his.close()]);
      });
    });

    describe('the selected child', function () {
      let connectionId;

      before(async function () {
        connectionId = await connectionIdOf(sam);
      });

      it('is stored once per approval, with the API\'s guard, and kept alive by use', async function () {
        expect(await ask(sams, 'select_child', { childName: 'Noah' })).to.match(/^Selected child: Noah/);
        const pointer = await stored(pointerKey(connectionId));
        const selection = await stored(selectionKey(noahId, connectionId));
        expect(selection.selectionRevision).to.equal(pointer.selectionRevision);
        expect(await stored({ partition: `guard#${noahId}`, item: 'active' })).to.not.equal(null);
        // The pointer says nothing about which child it leads to.
        expect(JSON.stringify(pointer)).to.not.include(noahId);

        // An hour from its end, a use pushes both expiries back to 24 hours together.
        await Promise.all([pointerKey(connectionId), selectionKey(noahId, connectionId)].map(key => setExpiry(key, nowSeconds() + 3600)));
        expect(await ask(sams, 'list_journal_entries', { timeRange: 'last_7_days' })).to.include(NOAH_NOTE);
        for (const key of [pointerKey(connectionId), selectionKey(noahId, connectionId)]) {
          expect((await stored(key)).expiresAt).to.be.within(nowSeconds() + IDLE_SECONDS - 60, nowSeconds() + IDLE_SECONDS + 5);
        }

        // Claude asks several things at once: every request pushes the same rows back, and all are answered.
        await Promise.all([pointerKey(connectionId), selectionKey(noahId, connectionId)].map(key => setExpiry(key, nowSeconds() + 3600)));
        const store = createSelectionStore({ tableName: TABLE });
        const together = await Promise.all(Array.from({ length: 24 }, () => store.resolve(connectionId, [noahId])));
        expect(together).to.deep.equal(together.map(() => ({ childId: noahId })));
        expect((await stored(pointerKey(connectionId))).expiresAt).to.be.greaterThan(nowSeconds() + 3600);
      });

      it('never extends or restores anything for a child whose guard is gone, as it is once deletion begins', async function () {
        const guard = { partition: `guard#${noahId}`, item: 'active' };
        const soon = nowSeconds() + 3600;
        await Promise.all([pointerKey(connectionId), selectionKey(noahId, connectionId)].map(key => setExpiry(key, soon)));
        await documents.send(new DeleteCommand({ TableName: TABLE, Key: guard }));

        let refused;
        await createSelectionStore({ tableName: TABLE }).resolve(connectionId, [noahId]).catch(error => { refused = error; });
        expect(refused).to.be.an('error').with.property('name', 'SelectionUnavailableError');
        expect((await stored(selectionKey(noahId, connectionId))).expiresAt).to.equal(soon);
        expect((await stored(pointerKey(connectionId))).expiresAt).to.equal(soon);
        expect(await stored(guard)).to.equal(null);

        // Only the API puts a guard back, when the parent selects a child that is still there.
        expect(await ask(sams, 'select_child', { childName: 'Noah' })).to.match(/^Selected child: Noah/);
        expect(await stored(guard)).to.not.equal(null);
      });

      it('is over after 24 hours without use, whether or not the stored rows have been removed yet', async function () {
        await Promise.all([pointerKey(connectionId), selectionKey(noahId, connectionId)].map(key => setExpiry(key, nowSeconds() - 5)));
        expect(await ask(sams, 'list_journal_entries', { timeRange: 'last_7_days' })).to.equal(`Error: ${NO_CHILD}`);
        expect(await stored(pointerKey(connectionId))).to.equal(null);
        // Selecting again works from there.
        expect(await ask(sams, 'select_child', { childName: 'Noah' })).to.match(/^Selected child: Noah/);
        expect(await ask(sams, 'list_journal_entries', { timeRange: 'last_7_days' })).to.include(NOAH_NOTE);
      });

      it('fails the request when the stored selection cannot be read, never answering as if none were made', async function () {
        const failingReads = {
          send: command => (command instanceof GetCommand && command.input.Key.partition.startsWith('child#')
            ? Promise.reject(Object.assign(new Error('simulated outage'), { name: 'ProvisionedThroughputExceededException' }))
            : documents.send(command))
        };
        const answer = await ask(sams, 'list_journal_entries', { timeRange: 'last_7_days' }, 'legacy', hostedHandler({ client: failingReads }));
        expect(answer).to.equal('Error: VillageMetrics could not check which child is selected. Try again.');
        expect(await stored(pointerKey(connectionId))).to.not.equal(null);
        expect(dataRequests().some(request => request.path.startsWith('/v1/feed/'))).to.equal(false);
      });
    });

    describe('limits', function () {
      it('refuses to send an answer over the size limit, whole, and says so', async function () {
        await ask(sams, 'select_child', { childName: 'Noah' });
        logged.length = 0;
        const member = index => ({ userId: `member-${index}`, name: `Helper ${index} ${'x'.repeat(900)}`, caregiverType: 'therapistAba', inviteStatus: 'accepted' });
        live.intercept = request => (request.url.split('?')[0] === `/v1/children/${noahId}/village`
          ? { status: 200, body: { village: Array.from({ length: 900 }, (_, index) => member(index)) } }
          : undefined);
        const hosted = await claude(sams, 'auto');
        let refusal;
        try { await hosted.call('list_village_members'); } catch (error) { refusal = error; }
        await hosted.close();
        expect(refusal).to.be.instanceOf(ToolError);
        expect(refusal.message).to.equal(`Error: ${TOO_LARGE_MESSAGE}`);
        const record = logged.find(entry => entry.tool === 'list_village_members');
        expect(record).to.include({ status: 200, toolOutcome: 'too_large' });
        expect(record.responseBytes).to.be.below(2000);
      });

      it('stops work when its time is up and says so, in time to be heard', async function () {
        // The stored selection takes three seconds to read; the session is found at once.
        const slowReads = {
          send: async command => {
            if (command instanceof GetCommand && !command.input.Key.item.startsWith('session#')) await new Promise(resolve => setTimeout(resolve, 3000));
            return documents.send(command);
          }
        };
        const slow = hostedHandler({ client: slowReads });
        const opened = await post(sams, rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude', version: '1' } }), slow);
        const startedAt = Date.now();
        // The function has 5.5 seconds left: half a second of work, and five kept back to answer.
        const response = await slow(albEvent('POST', rpc('tools/call', { name: 'list_journal_entries', arguments: { timeRange: 'last_7_days' } }),
          { authorization: `Bearer ${sams.access_token}`, 'mcp-protocol-version': '2025-11-25', 'mcp-session-id': header(opened, 'mcp-session-id') }),
        { getRemainingTimeInMillis: () => 5500 });
        expect(Date.now() - startedAt).to.be.below(2500);
        expect(response.statusCode).to.equal(200);
        expect(JSON.parse(response.body).result).to.deep.equal({ content: [{ type: 'text', text: `Error: ${TIMEOUT_MESSAGE}` }], isError: true });
        expect(logged.at(-1)).to.include({ toolOutcome: 'timeout' });
      });
    });

    describe('when the credential cannot be checked', function () {
      it('answers 503 and reaches no tool while the API cannot answer', async function () {
        live.intercept = request => (request.url === '/v1/assistant-connection/exchange' ? { status: 503, body: { code: 'ASSISTANT_EXCHANGE_UNAVAILABLE' } } : undefined);
        const response = await post(sams, rpc('tools/call', { name: 'list_children', arguments: {} }));
        expect(response.statusCode).to.equal(503);
        expect(challenge(response)).to.equal(undefined);
        expect(dataRequests()).to.deep.equal([]);
        expect(logged.at(-1)).to.include({ outcome: 'exchange_unavailable' });
      });

      it('answers 503, and records it for the alarm, when the API refuses the function\'s own secret', async function () {
        live.secretReads = 0;
        const response = await post(sams, rpc('tools/call', { name: 'list_children', arguments: {} }), hostedHandler({ secret: 'not-the-secret' }));
        expect(response.statusCode).to.equal(503);
        expect(dataRequests()).to.deep.equal([]);
        // It read the secret again once, in case it had been rotated, before giving up.
        expect(live.secretReads).to.equal(1);
        expect(logged.at(-1)).to.include({ outcome: 'service_identity_rejected' });
      });

      it('tells Claude the connection has ended when the approval ends while a request is under way', async function () {
        live.intercept = request => (request.url === '/v1/children/me/all' ? { status: 401, body: { code: 'ASSISTANT_CONNECTION_ENDED' } } : undefined);
        expect(await ask(sams, 'list_children')).to.equal(`Error: Failed to list children: ${ENDED}`);
      });
    });

    describe('every request is checked again', function () {
      const expectEnded = async tokens => {
        apiRequests.length = 0;
        for (const body of [rpc('tools/list'), rpc('tools/call', { name: 'list_children', arguments: {} })]) {
          const response = await post(tokens, body);
          expect(response.statusCode).to.equal(401);
          expect(challenge(response)).to.equal(`${CHALLENGE()}, error="invalid_token", error_description="${ENDED}"`);
          expect(response.body).to.not.match(/Maya|Theo|Noah/);
        }
        expect(dataRequests()).to.deep.equal([]);
      };
      const expectWorking = async (tokens, names) => {
        const children = JSON.parse(await ask(tokens, 'list_children')).children.map(child => child.fullName).sort();
        expect(children).to.deep.equal(names);
      };

      it('keeps working when Claude renews its credential, with no new sign-in', async function () {
        // First with too little of Claude's hour left to finish a tool call, then with the hour up.
        for (const expiresAt of [nowSeconds() + 30, nowSeconds() - 5]) {
          await connectSite.dynamodb.send(new UpdateCommand({
            TableName: connectSite.CREDENTIALS_TABLE,
            Key: { secretHash: secrets.hashSecret(sams.access_token) },
            UpdateExpression: 'SET expiresAt = :expiresAt',
            ExpressionAttributeValues: { ':expiresAt': expiresAt }
          }));
          const expired = await post(sams, rpc('tools/call', { name: 'list_children', arguments: {} }));
          expect(expired.statusCode).to.equal(401);
          // No description: nothing has ended, Claude only has to renew.
          expect(challenge(expired)).to.equal(`${CHALLENGE()}, error="invalid_token"`);
          expect(dataRequests()).to.deep.equal([]);
        }

        sams = ok(await connectSite.refresh(api.server, sams.refresh_token));
        await expectWorking(sams, ['Noah Rivera']);
        // The selection made before the renewal is still the approval's selection.
        expect(await ask(sams, 'list_journal_entries', { timeRange: 'last_7_days' })).to.include(NOAH_NOTE);
      });

      it('stops reading a child from the next request after the parent role there is gone, and reads again when it returns', async function () {
        // Sam becomes a second parent of Theo, so Lindsey's role there can change.
        await api.joinVillage(lindsey, theoId, sam, 'parentGuardian', 'Sam Rivera');
        expect(await ask(lindseys, 'select_child', { childName: 'Theo' })).to.match(/^Selected child: Theo/);
        expect(JSON.parse(await ask(lindseys, 'get_behavior_scores', { date: today })).childName).to.equal('Theo Thompson');

        const setRole = caregiverType => as(sam, app().put(`/v1/children/${theoId}/village/${lindsey.userId}`))
          .send({ caregiverType, permissions: ['viewJournalNotes', 'viewBehaviorData', 'contributeData'] });
        ok(await setRole('therapistAba'));
        // Still a parent of Maya, so the approval stands; Theo is out of reach and out of every answer.
        await expectWorking(lindseys, ['Maya Thompson']);
        expect(await ask(lindseys, 'get_date_range_metadata')).to.equal(`Error: ${NO_CHILD}`);
        expect(await ask(lindseys, 'select_child', { childName: 'Theo' })).to.match(/^Error: Child "Theo" not found/);
        await expectWorking(sams, ['Noah Rivera', 'Theo Thompson']);

        ok(await setRole('parentGuardian'));
        await expectWorking(lindseys, ['Maya Thompson', 'Theo Thompson']);
        // The earlier selection does not come back with the role.
        expect(await ask(lindseys, 'get_date_range_metadata')).to.equal(`Error: ${NO_CHILD}`);
      });

      it('ends the approval for good when the person is no longer a parent or guardian of any child', async function () {
        const dana = await api.registerUser();
        await api.joinVillage(sam, noahId, dana, 'parentGuardian', 'Dana Rivera');
        const danas = await connect(dana);
        await expectWorking(danas, ['Noah Rivera']);

        ok(await as(sam, app().delete(`/v1/children/${noahId}/village/${dana.userId}`)), 204);
        await expectEnded(danas);
        // Becoming a parent again does not bring the approval back; signing in and approving again does.
        await api.joinVillage(sam, noahId, dana, 'parentGuardian', 'Dana Rivera');
        await expectEnded(danas);
        expect((await connectSite.refresh(api.server, danas.refresh_token)).status).to.equal(400);
        await expectWorking(await connect(dana), ['Noah Rivera']);
      });

      it('retrieves nothing after a disconnection, says the connection has ended, and works again only after a new approval', async function () {
        await expectWorking(lindseys, ['Maya Thompson', 'Theo Thompson']);
        await disconnect(lindsey);
        await expectEnded(lindseys);
        // Claude's client sees the refusal as a failed connection, not as an empty answer.
        let failure;
        try { await claude(lindseys, 'auto'); } catch (error) { failure = error; }
        expect(failure, 'the client connected').to.be.instanceOf(Error);
        // Renewal is refused too, without saying why.
        const renewal = await connectSite.refresh(api.server, lindseys.refresh_token);
        expect(renewal.status).to.equal(400);
        expect(renewal.body.error).to.equal('invalid_grant');

        const again = await connect(lindsey);
        await expectWorking(again, ['Maya Thompson', 'Theo Thompson']);
        await expectEnded(lindseys);
        lindseys = again;
      });

      it('retrieves nothing after access is turned off, and turning it on again restores nothing', async function () {
        await setAllowed(lindsey, false);
        await expectEnded(lindseys);
        await setAllowed(lindsey, true);
        await expectEnded(lindseys);
        lindseys = await connect(lindsey);
        await expectWorking(lindseys, ['Maya Thompson', 'Theo Thompson']);
      });

      it('stops the earlier approval when a new one replaces it', async function () {
        const replacement = await connect(lindsey, connectSite.CLAUDE_CODE(52011));
        await expectEnded(lindseys);
        await expectWorking(replacement, ['Maya Thompson', 'Theo Thompson']);
        // A child selected under the earlier approval is not selected under the new one.
        expect(await ask(replacement, 'get_date_range_metadata')).to.equal(`Error: ${NO_CHILD}`);
      });
    });
  });
});
