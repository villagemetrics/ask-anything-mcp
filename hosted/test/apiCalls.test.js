// The API accepts a hosted request's credential on a fixed list of calls and refuses it on
// every other. hosted/api-calls.json is that list, byte for byte the API's own copy
// (api: test/fixtures/hosted-tool-api-calls.json; the live suite compares the two files). This
// checks the tools' side of it: the calls the API client makes are exactly the ones listed.
//
//   npm run test:hosted
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { VMApiClient } from '../../src/clients/vmApiClient.js';
import { checkPath, addPath } from '../../src/emailImport/importApi.js';
import { muteToolLogs } from '../../src/utils/logger.js';

muteToolLogs();

const LISTED = JSON.parse(readFileSync(new URL('../api-calls.json', import.meta.url), 'utf8'));
// postEmailImport takes its path from the import tools, which send exactly these two.
const IMPORT_PATHS = [checkPath(':childId'), addPath(':childId')];
const DELEGATED_TOKEN = `vmc_dt_${'b'.repeat(43)}`;

describe('Hosted tools: the API calls a request may make', function () {
  it('makes exactly the listed calls, with the request credential, to the configured API and no redirect', async function () {
    const client = new VMApiClient({ tokenType: 'delegated', delegatedToken: DELEGATED_TOKEN, apiBaseUrl: 'https://api.example' });
    const sent = [];
    client.client.defaults.adapter = async config => {
      sent.push(config);
      return { status: 200, statusText: 'OK', data: {}, headers: {}, config };
    };
    // Each placeholder stands where the listed path has its parameter.
    const calls = {
      getChildren: [],
      getBehaviorData: [':childId', ':date'],
      searchJournals: [':childId', 'calm corner'],
      listJournalEntries: [':childId'],
      getDateRangeMetadata: [':childId'],
      getJournalEntry: [':childId', ':journalEntryId'],
      getAnalysisData: [':childId', ':timeRange', ':analysisType'],
      getBehaviorGoals: [':childId'],
      getMedications: [':childId'],
      getVillageMembers: [':childId'],
      submitProductFeedback: ['It works'],
      putAssistantSelection: ['child-1', null],
      postEmailImport: [IMPORT_PATHS[0], {}],
      getDayScores: [':childId', '2026-10-01', '2026-10-31'],
      recordReportGuideRequest: ['doctor']
    };
    const methods = Object.getOwnPropertyNames(VMApiClient.prototype).filter(name => name !== 'constructor');
    expect(Object.keys(calls).sort(), 'a client method this test does not drive').to.deep.equal(methods.sort());
    for (const [method, args] of Object.entries(calls)) {
      await client[method](...args);
      if (method === 'postEmailImport') await client.postEmailImport(IMPORT_PATHS[1], {});
    }

    expect(sent.map(config => ({ method: config.method.toUpperCase(), path: config.url }))).to.deep.equal(LISTED);
    for (const config of sent) {
      expect(config.baseURL).to.equal('https://api.example');
      expect(config.maxRedirects).to.equal(0);
      expect(config.headers.Authorization).to.equal(`Bearer ${DELEGATED_TOKEN}`);
    }
  });

  it('stops calling the API once the request is out of time', async function () {
    const deadline = new AbortController();
    const client = new VMApiClient({
      tokenType: 'delegated', delegatedToken: DELEGATED_TOKEN, apiBaseUrl: 'https://api.example',
      call: { signal: deadline.signal, deadlineEpochMs: Date.now() + 60_000 }
    });
    const sent = [];
    client.client.defaults.adapter = async config => {
      sent.push(config);
      return { status: 200, statusText: 'OK', data: {}, headers: {}, config };
    };
    await client.getChildren();
    expect(sent[0].signal).to.equal(deadline.signal);
    expect(sent[0].timeout).to.be.at.most(30_000);

    deadline.abort();
    let refused;
    try { await client.getChildren(); } catch (error) { refused = error; }
    expect(refused?.message).to.equal('This request ran out of time. Try again.');
    expect(sent).to.have.length(1);
  });
});
