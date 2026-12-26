// Says which commit the development hosted function runs, and uses its report tools the way Claude
// does. Development only. It prints one line of JSON, or fails.
//
//   node hosted/check-development-release.js revision --environment dev
//   node hosted/check-development-release.js report-tools --environment dev
//
// `revision` changes nothing. `report-tools` connects as the parent of the made-up child that the API
// checkout's dev-tools/made-up-report-child/manage.js writes, replacing that parent's earlier
// connection. The emailed code of a test address is known only to the process that made it, so the
// sign-in and approval are served here by the API checked out beside this repository, over the same
// development tables; every tool call goes to the deployed function, and from it to the deployed API.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const DEVELOPMENT = Object.freeze({ account: '869935110269', region: 'us-east-1', function: 'vm-hosted-tools', address: 'https://connect-dev.villagemetrics.com/mcp' });
const REPORT_TOOLS = ['get_report_guide', 'read_journal_entries', 'get_day_scores', 'get_medicine_history', 'check_comparisons'];
const DAY_MS = 86400000;
const dayBefore = (date, days) => new Date(Date.parse(date) - days * DAY_MS).toISOString().slice(0, 10);

process.env.VM_API_CHECKOUT ||= resolve(dirname(fileURLToPath(import.meta.url)), '../../api');
const { deployedRevision: deployedApiRevision } = createRequire(import.meta.url)(resolve(process.env.VM_API_CHECKOUT, 'dev-tools/check-development-release.js'));

const aws = async (...args) => JSON.parse((await promisify(execFile)('aws', [...args, '--region', DEVELOPMENT.region, '--output', 'json'])).stdout);

/** The commit the function was built from. Fails while an update is under way. */
async function deployedRevision() {
  assert.equal((await aws('sts', 'get-caller-identity')).Account, DEVELOPMENT.account, 'This reads the development account only');
  const { Configuration, Code } = await aws('lambda', 'get-function', '--function-name', DEVELOPMENT.function);
  assert.deepEqual([Configuration.State, Configuration.LastUpdateStatus], ['Active', 'Successful'], 'An update is under way');
  const revision = /\/vm-hosted-tools:([0-9a-f]{40})$/.exec(Code.ImageUri)?.[1];
  assert.ok(revision, 'The running image is not tagged with a commit');
  return revision;
}

async function checkReportTools() {
  const apiRevision = await deployedApiRevision();
  const { startLocalApi } = await import('../test/live/localApi.js');
  const { apiRequire, server } = await startLocalApi();
  const { tellStory, CHILD, PARENT, TIME_ZONE } = apiRequire('./dev-tools/made-up-report-child/story');
  const { access_token: accessToken } = await apiRequire('./test/helpers/connectSiteHelpers').connect(server, PARENT.email, undefined, { timeZone: TIME_ZONE });

  const client = new Client({ name: 'development-release-check', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(new StreamableHTTPClientTransport(new URL(DEVELOPMENT.address), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
  const call = async (name, args = {}) => {
    const { content, isError } = await client.callTool({ name, arguments: args });
    const answer = content.map(({ text }) => text).join('');
    assert.ok(!isError, `${name}: ${answer}`);
    return answer;
  };
  const ask = async (name, args) => JSON.parse(await call(name, args));

  const offered = (await client.listTools()).tools.map(({ name }) => name);
  assert.deepEqual(REPORT_TOOLS.filter(name => !offered.includes(name)), [], 'Development offers every report tool');
  await call('select_child', { childName: CHILD.preferredName });
  assert.match(await call('get_report_guide', { report: 'doctor' }), /check_comparisons/, 'The whole guide comes back');

  // The day the records were last written, which decides what is in them.
  const { analysisMeta } = await apiRequire('./utils/s3Utils').getJsonObject(`analysis-results/children/${CHILD.childId}/last_365_days/users/village/medications/analysis.json`);
  const endDate = analysisMeta.generatedOn.slice(0, 10);
  const range = { startDate: dayBefore(endDate, 89), endDate };
  const written = tellStory(endDate).entries.filter(({ date }) => date >= range.startDate && date <= endDate);

  const history = await ask('get_medicine_history');
  assert.equal(history.comparisons, 'ready');
  assert.equal((await ask('read_journal_entries', range)).total, written.length, 'Every entry of the last 90 days is counted');
  const { scoredDays } = await ask('get_day_scores', range);
  assert.ok(scoredDays > 0, 'The last 90 days have scores');
  const { counts: [count], averages: [average] } = await ask('check_comparisons', {
    counts: [{ name: 'counts', first: { times: 11, outOf: 58 }, second: { times: 4, outOf: 50 } }],
    averages: [{ name: 'halves', first: { startDate: range.startDate, endDate: dayBefore(endDate, 45) }, second: { startDate: dayBefore(endDate, 44), endDate } }]
  });
  assert.deepEqual(count, { name: 'counts', firstPercent: 19, secondPercent: 8, clear: true, direction: 'less' });
  assert.equal(average.first.scoredDays + average.second.scoredDays, scoredDays, 'Both halves are the same 90 days');
  assert.ok(average.comparison.word, 'Averages are compared');
  await client.close();
  return { apiRevision, stretches: history.stretches.length, entries: written.length, scoredDays };
}

const CHECKS = { revision: async () => ({}), 'report-tools': checkReportTools };

async function main() {
  const [check, flag, environment, ...rest] = process.argv.slice(2);
  assert.ok(CHECKS[check] && flag === '--environment' && environment === 'dev' && !rest.length, 'Usage: check-development-release.js revision|report-tools --environment dev');
  process.env.AWS_PROFILE ||= 'vmdev';
  // The API logs to standard output, which carries only the result here.
  const print = process.stdout.write.bind(process.stdout);
  process.stdout.write = () => true;
  const revision = await deployedRevision();
  const found = await CHECKS[check]();
  assert.equal(await deployedRevision(), revision, 'The function was deployed again during the check');
  print(`${JSON.stringify({ check, environment, revision, ...found })}\n`);
}

main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
