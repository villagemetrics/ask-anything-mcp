// Every capability the connection carried over, asked for as Claude asks, on both protocols: an
// MCP call to POST /mcp, the whole function behind it, and only the VillageMetrics API stood in
// for (AC-TOOLS-01, AC-TOOLS-02). The answers are the ones test/tools/toolAnswers.test.js holds
// the tools themselves to. That the real API gives these answers is proved by
// hosted/test/live/hostedToolsLiveApi.js.
//
//   AWS_PROFILE=vmdev npm run test:hosted
import { readFileSync } from 'node:fs';
import { expect } from 'chai';
import { CHILD_NAME, LEAKED, TOOL_ANSWERS } from '../../test/fixtures/toolAnswers.js';
import { DEVICE_INSTRUCTION } from './deviceInstruction.js';
import { startHostedStand } from './hostedStand.js';

const [userId, email, phoneNumber, inviteCode] = LEAKED;
const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const MODES = ['legacy', 'auto'];
const REPORT_TOOLS = ['get_report_guide', 'read_journal_entries', 'get_day_scores', 'get_medicine_history', 'check_comparisons'];
const IMPORT_TOOLS = ['begin_email_import', 'check_email_imports', 'prepare_email_review', 'add_email_journal_entries'];
const HELP = '# External AI Integration\n\nConnect Claude to VillageMetrics.\n';
// Help about the app itself may name the parent's device, and says what it always said.
const APP_HELP = '# Troubleshooting\n\nUpdate the app from the App Store. If that fails, delete it, install it again and restart your phone.\n';

describe('Hosted tools: what Claude can read and send', function () {
  this.timeout(60000);
  const zone = process.env.TZ;
  const realFetch = globalThis.fetch;
  let stand;

  before(async () => {
    // The function's own clock is UTC.
    process.env.TZ = 'UTC';
    // Product help is read from the public documentation site, which is production: it is stood in for here.
    globalThis.fetch = async (url, init) => {
      const address = String(url);
      if (!address.startsWith('https://docs.villagemetrics.com/')) return realFetch(url, init);
      if (address.endsWith('/mcp-file-mapping.json')) return Response.json({ sections: {
        'ai-tools-integration': { main: ['ai-tools-integration.md'] }, 'troubleshooting-technical-issues': { main: ['troubleshooting.md'] }
      } });
      if (address.endsWith('/raw/troubleshooting.md')) return new Response(APP_HELP);
      return address.endsWith('/raw/ai-tools-integration.md') ? new Response(HELP) : new Response('', { status: 404 });
    };
    stand = await startHostedStand();
  });
  after(async () => {
    globalThis.fetch = realFetch;
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    await stand?.stop();
  });

  /** A parent of Maya and Theo whose API answers are the shared ones, with Maya selected unless told otherwise. */
  async function parent({ select = true, ...options } = {}) {
    const maya = { childId: stand.childId(), fullName: CHILD_NAME, preferredName: 'Maya', nicknames: ['May'] };
    const theo = { childId: stand.childId(), fullName: 'Theo Thompson', preferredName: 'Theo' };
    // The API answers with each child's whole record, the people around them included.
    const record = { conditions: ['autism'], village: [{ userId, name: 'Dana Cole', caregiverType: 'therapistAba', email, phoneNumber, inviteCode }] };
    const family = stand.family({ children: [{ ...maya, ...record }, { ...theo, ...record }], allowChanges: true, ...options });
    for (const { api } of TOOL_ANSWERS) Object.assign(family.answers, api);
    family.answers['POST /v1/product-feedback'] = { success: true };
    if (select) await stand.ask(family, 'select_child', { childName: 'Maya' });
    return { family, maya, theo };
  }

  for (const mode of MODES) {
    describe(mode === 'legacy' ? 'on the earlier protocol' : 'on the 2026-07-28 protocol', function () {
      it('AC-TOOLS-01, AC-BOUNDARY-06: every tool that reads the child\'s record gives its answer, and no other field', async function () {
        // A zone whose date is not the function's own (UTC) date at this moment. Only the day counts of a search and
        // of the journal list, and the days that list covers, may follow it.
        const timeZone = new Date().getUTCHours() >= 10 ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago';
        const { family } = await parent({ timeZone });
        const answers = await Promise.all(TOOL_ANSWERS.map(({ tool, args }) => stand.ask(family, tool, args, mode)));
        const answerOf = name => answers[TOOL_ANSWERS.findIndex(({ tool }) => tool === name)];
        for (const { results: [found] } of [answerOf('search_journal_entries'), answerOf('list_journal_entries')]) {
          expect(found.daysAgo).to.be.a('number');
          found.daysAgo = null;
        }
        const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
        expect(answerOf('list_journal_entries').dateRange.endDate).to.equal(today);
        answerOf('list_journal_entries').dateRange = TOOL_ANSWERS.find(({ tool }) => tool === 'list_journal_entries').answer.dateRange;
        TOOL_ANSWERS.forEach(({ tool, answer }, index) => expect(answers[index], tool).to.deep.equal(answer));
        for (const detail of LEAKED) expect(JSON.stringify(answers), detail).to.not.include(detail);
        const asked = path => stand.sent(family).find(request => request.path.endsWith(path));
        for (const { query, body, api } of TOOL_ANSWERS.filter(each => each.query || each.body)) {
          const path = Object.keys(api)[0].split(' ')[1].replace(':childId', family.children[0].childId);
          if (query) expect(asked(path).query).to.deep.equal(query);
          if (body) expect(asked(path).body).to.deep.equal(body);
        }
      });

      it('AC-TOOLS-01, AC-BOUNDARY-06: lists the children by name alone, and a selected child stays selected in the next conversation', async function () {
        const { family, maya, theo } = await parent({ select: false });
        expect(await stand.ask(family, 'list_children', {}, mode)).to.deep.equal({
          totalCount: 2, parentCount: 2, caregiverCount: 0,
          children: [{ ...maya, relationship: 'parent' }, { ...theo, nicknames: [], relationship: 'parent' }],
          message: 'You have access to 2 children. Use select_child with any name to continue.'
        });
        expect(await stand.ask(family, 'select_child', { childName: 'Zelda' }, mode)).to.equal(
          'Error: Child "Zelda" not found. You have access to 2 children. Use "list_children" to see available options.');
        // Each call is a conversation of its own.
        for (const [childName, preferredName, child] of [['theo', 'Theo', theo], ['May', 'Maya', maya], ['Theo Thompson', 'Theo', theo]]) {
          expect(await stand.ask(family, 'select_child', { childName }, mode)).to.equal(
            `Selected child: ${preferredName}. You can now ask questions about this child's behavior, journal entries, medications, and more.`);
          stand.forgetRequests();
          expect((await stand.ask(family, 'list_village_members', {}, mode)).childName).to.equal(child.fullName);
          expect(stand.sent(family).map(request => request.path)).to.include(`/v1/children/${child.childId}/village`);
        }
      });

      it('AC-TOOLS-01: sends product feedback, looks up product help and gives the version', async function () {
        const { family } = await parent({ select: false });
        const feedback = await stand.ask(family, 'submit_product_feedback', { feedbackText: ' More timers, please. ' }, mode);
        expect(feedback).to.deep.include({
          success: true, message: 'Thank you for your feedback! Your input has been submitted to the Village Metrics team and will help us improve the application.'
        });
        expect(stand.sent(family).filter(request => request.path === '/v1/product-feedback').map(({ method, body }) => ({ method, body })))
          .to.deep.equal([{ method: 'POST', body: { feedbackText: 'More timers, please.', source: 'ask-anything' } }]);

        const help = await stand.ask(family, 'get_product_help', { section: 'ai-tools-integration' }, mode);
        expect(help).to.deep.include({ section: 'ai-tools-integration', mainDocumentation: [{ file: 'ai-tools-integration.md', content: HELP }], supplementalDocumentation: [] });
        const appHelp = await stand.ask(family, 'get_product_help', { section: 'troubleshooting-technical-issues' }, mode);
        expect(appHelp.mainDocumentation, 'AC-TOOLS-02: help about the app is passed on whole').to.deep.equal([{ file: 'troubleshooting.md', content: APP_HELP }]);
        expect(await stand.ask(family, 'get_version_info', {}, mode)).to.deep.equal({ name: 'VillageMetrics tools', version });
      });

      it('AC-TOOLS-01: counts the days since an entry from today in the approval\'s time zone, and leaves them out without one', async function () {
        // These two zones are never on the same date.
        const daysSinceEntry = timeZone => (Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date())) - Date.parse('2026-11-08')) / 86400000;
        await Promise.all(['Pacific/Kiritimati', 'Pacific/Pago_Pago'].map(async timeZone => {
          const { family } = await parent({ timeZone });
          const before = daysSinceEntry(timeZone);
          const { results } = await stand.ask(family, 'search_journal_entries', { query: 'supper' }, mode);
          expect(results[0].daysAgo, timeZone).to.be.oneOf([before, daysSinceEntry(timeZone)]);
        }));
        const { family } = await parent({ timeZone: null });
        expect((await stand.ask(family, 'search_journal_entries', { query: 'supper' }, mode)).results[0].daysAgo).to.equal(null);
      });

      it('AC-TOOLS-02: no tool, answer or refusal tells the parent to install, update or reconfigure anything', async function () {
        const { family } = await parent({ select: false });
        const claude = await stand.claude(family, mode);
        const tools = await claude.tools();
        await claude.close();
        const others = ['list_children', 'select_child', 'get_version_info', 'get_product_help', 'submit_product_feedback', ...IMPORT_TOOLS, ...REPORT_TOOLS];
        expect(tools.map(tool => tool.name)).to.have.members([...TOOL_ANSWERS.map(({ tool }) => tool), ...others]);

        const said = [['the tool list', tools]];
        const ask = async (when, name, args = {}, from = family) => {
          const answer = await stand.ask(from, name, args, mode);
          said.push([`${name}, ${when}`, answer]);
          return answer;
        };
        const askAll = when => Promise.all(TOOL_ANSWERS.map(({ tool, args }) => ask(when, tool, args)));
        const refused = answers => answers.forEach(answer => expect(String(answer)).to.match(/^Error: /));

        refused(await askAll('with no child selected'));
        refused([await ask('with a name nobody has', 'select_child', { childName: 'Zelda' })]);
        await ask('answered', 'list_children');
        await ask('answered', 'get_version_info');
        await ask('answered', 'submit_product_feedback', { feedbackText: 'More timers.' });
        refused([await ask('for an unknown topic', 'get_product_help', { section: 'no-such-topic' })]);
        await ask('answered', 'select_child', { childName: 'Maya' });
        for (const answer of await askAll('answered')) expect(String(answer)).to.not.match(/^Error: /);

        for (const refusal of [{ status: 401 }, { status: 403, body: { code: 'MCP_CHILD_ACCESS_DENIED' } }, { status: 404 }, { status: 500 }]) {
          family.refusal = { body: { error: 'Refused' }, ...refusal };
          // Some tools explain a refusal in an answer of their own, so what matters here is that it isn't the record.
          const answers = await askAll(`answered ${refusal.status}`);
          TOOL_ANSWERS.forEach(({ tool, answer }, index) => expect(answers[index], `${tool}, ${refusal.status}`).to.not.deep.equal(answer));
          // The approval ended after this request was let in.
          if (refusal.status === 401) expect(answers[0]).to.include('This VillageMetrics connection has ended. Choose Connect again in Claude.');
          refused([await ask(`answered ${refusal.status}`, 'submit_product_feedback', { feedbackText: 'More timers.' })]);
        }
        family.refusal = null;

        // The import tools, refused for a wrong handle and with the permission off.
        const item = { candidateHandle: 'email_x', senderAddress: 'a@b.example', subject: 'Tuesday', arrivedAt: '2026-12-15T19:04:31Z', text: 'A good day.' };
        const readOnly = (await parent({ allowChanges: false })).family;
        for (const [from, when] of [[family, 'with a wrong handle'], [readOnly, 'with changes off']]) {
          await ask(when, 'begin_email_import', { childId: from.children[0].childId }, from);
          refused([
            await ask(when, 'check_email_imports', { requestHandle: 'import_x', items: [{ ref: 1, ...item }] }, from),
            await ask(when, 'prepare_email_review', { requestHandle: 'import_x', candidateHandles: ['email_x'] }, from),
            await ask(when, 'add_email_journal_entries', { listHandle: 'list_x', decision: 'approvedList', items: [item] }, from)
          ]);
        }

        for (const [what, words] of said) expect(JSON.stringify(words), what).to.not.match(DEVICE_INSTRUCTION);
      });
    });
  }
});
