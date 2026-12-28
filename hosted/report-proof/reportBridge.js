// The report check: a coding agent plays Claude and makes one report from made-up development
// records through the hosted tools. The agent is the model. Nothing here calls one.
//
//   export AWS_PROFILE=vmdev VM_API_CHECKOUT=../api CHROMIUM_PATH=/usr/bin/chromium            (Node 22)
//   node hosted/report-proof/reportBridge.js 2026-12-26 doctor [port]     a case in cases/cases.json (default port 8792)
//
// The date is the day `node dev-tools/made-up-report-child/manage.js write` last ran in the API's
// checkout. It serves the API from that checkout, connects as the case's parent, and offers:
//
//   GET  /case                              what the parent knows and asks, their files, and what to check
//   GET  /vm/tools                          the hosted tools and the instructions Claude is given
//   POST /vm/call  {name, arguments}        one MCP tool call
//   POST /page     {html}                   prints a finished page to letter size: its faults, and where its pictures are
//   POST /stop                              ends the check
//
// Leave search_journal_entries out: it uses the app's own AI, which development pays for.
// A demo case keeps the demo parent's earlier connection. See the README for REPORT_DEMO_STATE.
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostedLive } from '../test/live/hostedLiveHarness.js';
import { connectDemoParent, lockDemoSession } from './demoParent.js';
import { openBrowser, printPage } from './printedPage.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const RENEW_EVERY_MS = 30 * 60 * 1000;
const read = path => readFileSync(join(HERE, 'cases', path), 'utf8').trim();

const [recordsWritten, caseName, port = '8792'] = process.argv.slice(2);
const chosen = JSON.parse(read('cases.json'))[caseName];
if (!/^\d{4}-\d{2}-\d{2}$/.test(recordsWritten || '') || !chosen) throw new Error('Give the day the records were written and one case from cases/cases.json');
const { sheet, attachments = [], report = 'doctor', data = 'made-up', ...checks } = chosen;
const daysAgo = days => new Date(Date.parse(`${recordsWritten}T12:00:00Z`) - days * 86_400_000)
  .toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const live = await hostedLive();
const { api } = live;
const { PARENT, TIME_ZONE } = api.apiRequire('./dev-tools/made-up-report-child/story');
let browser;
let demoSession;
let tokens;
let mcp;
let renewal;
let stopping;
function stop() {
  stopping ??= (async () => {
    clearInterval(renewal);
    await mcp?.close();
    demoSession?.close();
    await browser?.close();
    api.stop();
  })();
  return stopping;
}

try {
  browser = await openBrowser(api);
  if (data === 'demo') {
    if (process.env.REPORT_DEMO_STATE) demoSession = lockDemoSession(process.env.REPORT_DEMO_STATE);
    tokens = demoSession ? await demoSession.connect(live, TIME_ZONE) : await connectDemoParent(live, TIME_ZONE);
  } else {
    tokens = await live.connect(PARENT, undefined, { timeZone: TIME_ZONE });
  }
  renewal = setInterval(async () => {
    const renewed = await live.connectSite.refresh(api.server, tokens.refresh_token);
    if (renewed.status !== 200) return console.error(`The sign-in could not be renewed (${renewed.status})`);
    tokens = renewed.body;
    demoSession?.save(tokens);
  }, RENEW_EVERY_MS);
  mcp = await live.claude({ get access_token() { return tokens.access_token; } }, 'auto');
} catch (error) {
  await stop();
  throw error;
}

const folder = join(HERE, 'runs', new Date().toISOString().replace(/[:.]/g, '-'), caseName);
let versions = 0;
const routes = {
  'GET /case': async () => ({
    report,
    parent: read(sheet).replace(/\{\{date:(-?\d+)\}\}/g, (_, days) => daysAgo(Number(days))),
    appMessage: data === 'demo' ? JSON.parse(read('app-messages.json'))[report] : undefined,
    files: attachments.map(file => ({ file, text: read(`attachments/${file}`) })),
    checks
  }),
  'GET /vm/tools': async () => ({ instructions: mcp.client.getInstructions(), tools: await mcp.tools() }),
  'POST /vm/call': async ({ name, arguments: args = {} }) => {
    const { content, isError } = await mcp.client.callTool({ name, arguments: args });
    return { isError: isError === true, text: content.map(part => part.text).join('\n') };
  },
  'POST /page': async ({ html }) => {
    mkdirSync(folder, { recursive: true });
    const { faults, sheets } = await printPage(browser, html, folder, `version${++versions}`);
    return { faults, sheets, savedIn: folder };
  },
  'POST /stop': async () => {
    await stop();
    setImmediate(() => process.exit(0));
    return { stopped: true };
  }
};

createServer(async (request, response) => {
  response.setHeader('Content-Type', 'application/json');
  const route = routes[`${request.method} ${request.url}`];
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (!route) response.statusCode = 404;
    const answer = route ? await route(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) : { error: 'No such route' };
    response.end(JSON.stringify(answer, null, 2));
  } catch (error) {
    response.statusCode = 500;
    response.end(JSON.stringify({ error: error.message }));
  }
}).listen(Number(port), '127.0.0.1', () => console.log(`Report check ready on http://127.0.0.1:${port} for the ${caseName} case`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop().finally(() => process.exit(0)));
