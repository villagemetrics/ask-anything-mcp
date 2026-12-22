// A whole email import as Claude makes it: begin, check, review and add, each an MCP call to
// POST /mcp and each its own conversation, with the import kept in the real development table
// between them (AC-IMPORT-01). hosted/test/live/hostedEmailImportLiveApi.js runs it against the real API.
//
//   AWS_PROFILE=vmdev npm run test:hosted
import { expect } from 'chai';
import * as identity from '../../src/emailImport/identity.js';
import { DEVICE_INSTRUCTION } from './deviceInstruction.js';
import { startHostedStand } from './hostedStand.js';

const ZONE = 'America/New_York';
const LINDSEY = 'lindsey@family.example';
const daysAgo = days => new Date(Date.now() - days * 86400000).toISOString().replace(/\.\d+Z/, 'Z');

describe('Hosted tools: an email import from start to finish', function () {
  this.timeout(60000);
  let stand;
  before(async () => { stand = await startHostedStand(); });
  after(() => stand?.stop());

  for (const mode of ['legacy', 'auto']) {
    it(`AC-IMPORT-01: finds, checks, reviews and adds emails on the ${mode === 'legacy' ? 'earlier' : '2026-07-28'} protocol`, async function () {
      const childId = stand.childId();
      const lindsey = stand.family({
        children: [{ childId, fullName: 'Maya Thompson', preferredName: 'Maya' }], allowChanges: true, timeZone: ZONE,
        parentsAndGuardians: [{ name: 'Lindsey Thompson', address: LINDSEY }]
      });
      const said = [];
      const ask = async (name, args) => {
        const answer = await stand.ask(lindsey, name, args, mode);
        said.push(JSON.stringify(answer));
        return answer;
      };
      const importsSent = () => stand.sent(lindsey).filter(request => request.path.includes('/journal/email-imports'))
        .map(({ method, path, body }) => ({ call: `${method} ${path.replace(childId, ':childId')}`, body }));

      const mail = [
        { ref: 1, senderAddress: 'rivera@lincoln.example', subject: "Maya's day – Tuesday", arrivedAt: daysAgo(4), internetMessageId: '<tuesday@mail.lincoln.example>' },
        { ref: 2, senderAddress: 'rivera@lincoln.example', subject: "Maya's day – Monday", arrivedAt: daysAgo(5), internetMessageId: '<monday@mail.lincoln.example>' },
        { ref: 3, senderAddress: 'dana@speech.example', subject: 'Speech notes', arrivedAt: daysAgo(3), internetMessageId: '<speech@mail.speech.example>' }
      ];
      // Monday's email is in the journal already.
      lindsey.imports.save(mail[1]);

      const started = await ask('begin_email_import', { childId });
      expect(started, JSON.stringify(started)).to.include({ started: true, child: 'Maya', reviewMode: 'review', timeZone: ZONE });
      expect(started.parentsAndGuardians).to.deep.equal([{ name: 'Lindsey Thompson', address: LINDSEY }]);
      expect(importsSent()).to.deep.equal([{ call: 'POST /v1/children/:childId/journal/email-imports/check', body: { candidates: [] } }]);

      const checked = await ask('check_email_imports', { requestHandle: started.requestHandle, items: mail });
      expect(checked.results.map(({ ref, status }) => [ref, status])).to.deep.equal([[1, 'new'], [2, 'omit'], [3, 'new']]);
      const [tuesday, , speech] = checked.results.map(result => result.candidateHandle);

      const list = await ask('prepare_email_review', { requestHandle: started.requestHandle, candidateHandles: [tuesday, speech] });
      expect(list.listHandle, JSON.stringify(list)).to.be.a('string');

      stand.forgetRequests();
      const texts = ['Maya asked for a break when the room got loud.', 'Maya used a full sentence today.'];
      const addition = (item, candidateHandle, senderName, text) => ({ candidateHandle, senderAddress: item.senderAddress, senderName, subject: item.subject, arrivedAt: item.arrivedAt, text });
      const items = [addition(mail[0], tuesday, 'Ms. Rivera', texts[0]), addition(mail[2], speech, 'Dana Cole', texts[1])];
      const first = await ask('add_email_journal_entries', { listHandle: list.listHandle, decision: 'approvedList', items: items.slice(0, 1) });
      expect(first, JSON.stringify(first)).to.include({ child: 'Maya', added: 1, failed: 0, uncertain: 0, notAttempted: 0, complete: false });
      const second = await ask('add_email_journal_entries', { listHandle: list.listHandle, decision: 'approvedList', items: items.slice(1) });
      expect(second, JSON.stringify(second)).to.include({ child: 'Maya', added: 1, complete: true });
      expect([...first.results, ...second.results].map(({ candidateHandle, outcome, date }) => ({ candidateHandle, outcome, date }))).to.deep.equal([
        { candidateHandle: tuesday, outcome: 'added', date: mail[0].arrivedAt.slice(0, 10) },
        { candidateHandle: speech, outcome: 'added', date: mail[2].arrivedAt.slice(0, 10) }
      ]);

      // One request per approved email, with exactly what the parent approved and nothing about the one left out.
      const sent = importsSent();
      expect(sent.map(({ call }) => call)).to.deep.equal(Array(2).fill('POST /v1/children/:childId/journal/email-imports'));
      sent.forEach(({ body }, index) => {
        const item = items[index];
        expect(body.attemptId).to.match(/^[0-9a-f-]{36}$/);
        expect(body).to.deep.equal({
          attemptId: body.attemptId, permissionVersion: lindsey.permissionVersion, timeZone: ZONE,
          exactKey: identity.exactKey(childId, identity.normalizeMessageId(mail[index * 2].internetMessageId)),
          senderAddress: item.senderAddress, senderName: item.senderName, subject: item.subject, arrivedAt: body.arrivedAt, text: item.text
        });
        expect(new Date(body.arrivedAt).getTime()).to.equal(new Date(item.arrivedAt).getTime());
      });
      expect(new Set(sent.map(({ body }) => body.attemptId)).size).to.equal(2);

      // The list is done, so it can add nothing more.
      expect(await ask('add_email_journal_entries', { listHandle: list.listHandle, decision: 'approvedList', items })).to.include('This review list is no longer active');

      for (const words of said) expect(words, 'AC-TOOLS-02').to.not.match(DEVICE_INSTRUCTION);
      // Only the start of an import names the parents and guardians.
      for (const words of said.slice(1)) expect(words, 'AC-BOUNDARY-06').to.not.include(LINDSEY).and.not.include('Lindsey');
    });
  }

  /** An import with a review list ready to add, and each email's addition. */
  async function reviewed(family, childId, days) {
    const mail = days.map(day => ({ ref: day, senderAddress: 'rivera@lincoln.example', subject: `Day ${day}`, arrivedAt: daysAgo(day), internetMessageId: `<day-${day}@mail.lincoln.example>` }));
    const { requestHandle } = await stand.ask(family, 'begin_email_import', { childId });
    const handles = (await stand.ask(family, 'check_email_imports', { requestHandle, items: mail })).results.map(result => result.candidateHandle);
    const { listHandle } = await stand.ask(family, 'prepare_email_review', { requestHandle, candidateHandles: handles });
    const items = mail.map(({ senderAddress, subject, arrivedAt }, index) => ({ candidateHandle: handles[index], senderAddress, senderName: 'Ms. Rivera', subject, arrivedAt, text: `About day ${days[index]}.` }));
    const add = (some, mode) => stand.ask(family, 'add_email_journal_entries', { listHandle, decision: 'approvedList', items: some }, mode);
    return { mail, requestHandle, handles, items, add };
  }

  for (const mode of ['legacy', 'auto']) {
    it(`AC-IMPORT-04: tells Claude what was saved when the approval or the permission ends partway, on the ${mode === 'legacy' ? 'earlier' : '2026-07-28'} protocol`, async function () {
      const childId = stand.childId();
      const lindsey = stand.family({ children: [{ childId, fullName: 'Maya Thompson', preferredName: 'Maya' }], allowChanges: true, timeZone: ZONE });

      // The approval ends after the first of three emails sent in one call.
      const ended = await reviewed(lindsey, childId, [1, 2, 5]);
      lindsey.imports.script('add', undefined, { status: 401, data: {} });
      const during = await ended.add(ended.items, mode);
      expect(during, JSON.stringify(during)).to.include({ added: 1, failed: 1, notAttempted: 1, complete: false, ended: true });
      expect(during.results.map(({ candidateHandle, outcome }) => [candidateHandle, outcome])).to.deep.equal([[ended.handles[0], 'added'], [ended.handles[1], 'failed'], [ended.handles[2], 'not_attempted']]);

      // The parent turns changes off between two calls.
      const stopped = await reviewed(lindsey, childId, [3, 4]);
      expect(await stopped.add(stopped.items.slice(0, 1), mode)).to.include({ added: 1 });
      lindsey.allowChanges = false;
      stand.forgetRequests();
      const after = await stopped.add(stopped.items.slice(1), mode);
      expect(after, JSON.stringify(after)).to.deep.include({ added: 0, ended: true, earlierOutcomes: { added: [stopped.handles[0]] } });
      expect(stand.sent(lindsey).filter(request => request.path.includes('/journal/email-imports'))).to.deep.equal([]);
    });
  }

  it('AC-IMPORT-04: once the person is no longer the child\'s parent, a later call with that list learns nothing and sends nothing', async function () {
    const maya = { childId: stand.childId(), fullName: 'Maya Thompson', preferredName: 'Maya' };
    const theo = { childId: stand.childId(), fullName: 'Theo Thompson', preferredName: 'Theo' };
    const lindsey = stand.family({ children: [maya, theo], allowChanges: true, timeZone: ZONE, parentsAndGuardians: [{ name: 'Lindsey Thompson', address: LINDSEY }] });
    const { mail, requestHandle, handles, items: [first, second], add } = await reviewed(lindsey, maya.childId, [1, 2]);
    expect(await add([first])).to.include({ added: 1, complete: false });

    // The approval lives on for Theo.
    lindsey.children.shift();
    stand.forgetRequests();
    for (const mode of ['legacy', 'auto']) {
      const refusals = await Promise.all([
        add([second], mode),
        stand.ask(lindsey, 'check_email_imports', { requestHandle, items: mail }, mode),
        stand.ask(lindsey, 'prepare_email_review', { requestHandle, candidateHandles: handles }, mode)
      ]);
      for (const refusal of refusals) {
        expect(refusal, JSON.stringify(refusal)).to.be.a('string').and.match(/^Error: /);
        for (const handle of handles) expect(refusal).to.not.include(handle);
      }
    }
    expect(stand.sent(lindsey).filter(request => request.path.includes('/journal/email-imports'))).to.deep.equal([]);
  });
});
