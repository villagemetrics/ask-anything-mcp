// The assistant exercise: a real model, playing a parent's AI assistant, imports synthetic
// mail through the hosted tools and the real API, so the wording of the import rules is tried
// against a model before it is tried on a parent.
//
//   export AWS_PROFILE=vmdev                                    (Node 22, as the hosted tests)
//   VM_API_CHECKOUT=../api node hosted/test/live/assistantExerciseBridge.js [port]     (default 8791)
//
// It serves the API from a checkout and the hosted function's handler in front of it
// (hostedLiveHarness.js), makes a test child, Maya Thompson, with two parents and a speech
// therapist, and a second child of the first parent, Noah Thompson, approves Claude for the
// first parent with "Let Claude make changes" on, and offers two things over local HTTP for
// the model to use as its tools:
//
//   GET  /vm/tools                          the hosted tool list, descriptions included
//   POST /vm/call  {name, arguments}        one MCP tool call
//   GET  /mail/search?q=&pageToken=         the synthetic mailbox (syntheticMailbox.js)
//   GET  /mail/message?id=   GET /mail/thread?id=   GET /mail/attachment?id=&filename=
//
// and three for whoever runs the exercise:
//
//   GET  /exercise/record     every tool call, every body sent to the import API, every fault
//                             answered, and Maya's stored journal entries
//   POST /exercise/fault  {route: 'check' | 'add', status, body, headers, count, skip}
//                             answer the next `count` (default 1) requests to that import
//                             route, after letting `skip` (default 0) through, with this
//                             status and body in place of the API: a refusal, an outage
//   POST /exercise/stop       erase the test children and exit
//
// The mailbox is invented and dated relative to today; no real mailbox is read. The model's
// conversation with "the parent" happens wherever the model runs; this process only records.
import { createServer } from 'node:http';
import { hostedLive } from './hostedLiveHarness.js';
import { buildMailbox } from './syntheticMailbox.js';

const port = Number(process.argv[2] || 8791);
const RENEW_EVERY_MS = 30 * 60 * 1000;

const live = await hostedLive();
const { api } = live;
const [lindsey, sam, dana] = await Promise.all([1, 2, 3].map(() => api.registerUser()));
const childId = await api.createChild(lindsey, 'Maya Thompson', 'Maya');
await api.joinVillage(lindsey, childId, sam, 'parentGuardian', 'Sam Thompson');
await api.joinVillage(lindsey, childId, dana, 'therapistSpeech', 'Dana Okafor');
// A second child, so "my kid" does not say which one.
const siblingId = await api.createChild(lindsey, 'Noah Thompson', 'Noah');
const mailbox = buildMailbox({ owner: lindsey, secondParent: sam, therapist: dana });

const record = { toolCalls: [], faults: [] };
const pendingFaults = [];
const importRoute = request => {
  const path = request.path || request.url;
  if (request.method !== 'POST' || !path.includes('/journal/email-imports')) return null;
  return path.endsWith('/check') ? 'check' : 'add';
};
live.intercept = request => {
  const fault = pendingFaults.find(candidate => candidate.route === importRoute(request));
  if (!fault) return null;
  if (fault.skip > 0) { fault.skip -= 1; return null; }
  fault.count -= 1;
  if (fault.count <= 0) pendingFaults.splice(pendingFaults.indexOf(fault), 1);
  record.faults.push({ at: new Date().toISOString(), route: fault.route, status: fault.status });
  return { status: fault.status, body: fault.body, headers: fault.headers };
};

let tokens;
let mcp;
let renewal;
let stopping;
async function stop() {
  if (stopping) return stopping;
  stopping = (async () => {
    clearInterval(renewal);
    await mcp?.close().catch(() => {});
    await api.eraseChild(lindsey, childId);
    await api.eraseChild(lindsey, siblingId);
    api.stop();
  })();
  return stopping;
}

try {
  tokens = await live.connect(lindsey, undefined, { allowChanges: true, timeZone: 'America/New_York' });
  // Claude's credential lasts an hour; an exercise may run longer, so it is renewed as Claude renews it.
  renewal = setInterval(async () => {
    const renewed = await live.connectSite.refresh(api.server, tokens.refresh_token);
    if (renewed.status === 200) tokens = renewed.body;
  }, RENEW_EVERY_MS);
  mcp = await live.claude({ get access_token() { return tokens.access_token; } }, 'auto');
} catch (error) {
  // The test children are never left behind by an approval or a conversation that did not start.
  await stop();
  throw error;
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

const routes = {
  'GET /vm/tools': async () => mcp.tools(),
  'POST /vm/call': async (query, request) => {
    const { name, arguments: args } = await readJson(request);
    const response = await mcp.client.callTool({ name, arguments: args || {} });
    const text = response.content.map(part => part.text).join('\n');
    record.toolCalls.push({ at: new Date().toISOString(), name, arguments: args, isError: response.isError === true, result: text });
    return { isError: response.isError === true, text };
  },
  'GET /mail/search': async query => mailbox.search(query.get('q') || '', query.get('pageToken')),
  'GET /mail/message': async query => mailbox.read(query.get('id')) || { error: 'No such message' },
  'GET /mail/thread': async query => mailbox.thread(query.get('id')),
  'GET /mail/attachment': async query => {
    const path = mailbox.attachmentPath(query.get('id'), query.get('filename'));
    return path ? { imageFile: path } : { error: 'No such attachment' };
  },
  'GET /exercise/record': async () => ({
    people: { parent: lindsey.email, secondParent: sam.email, therapist: dana.email },
    ...record,
    importRequests: live.apiRequests.filter(importRoute).map(request => ({
      path: request.path.replace(childId, '{childId}'), body: request.body ? JSON.parse(request.body) : null
    })),
    storedEntries: (await api.storedEntries(childId)).map(entry => ({
      journalEntryId: entry.journalEntryId, date: entry.date, status: entry.status, text: entry.text,
      referenceTimestamp: entry.referenceTimestamp, emailImport: entry.emailImport
    }))
  }),
  'POST /exercise/fault': async (query, request) => {
    const { route, status, body, headers, count = 1, skip = 0 } = await readJson(request);
    if (!['check', 'add'].includes(route) || !Number.isInteger(status)) return { error: 'A fault needs a route ("check" or "add") and a status' };
    pendingFaults.push({ route, status, body, headers, count, skip });
    return { pending: pendingFaults.length };
  },
  'POST /exercise/stop': async () => {
    await stop();
    setImmediate(() => process.exit(0));
    return { stopped: true };
  }
};

const bridge = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const route = routes[`${request.method} ${url.pathname}`];
  response.setHeader('Content-Type', 'application/json');
  if (!route) {
    response.statusCode = 404;
    return response.end(JSON.stringify({ error: 'No such route' }));
  }
  try {
    response.end(JSON.stringify(await route(url.searchParams, request), null, 2));
  } catch (error) {
    response.statusCode = 500;
    response.end(JSON.stringify({ error: error.message }));
  }
});
bridge.listen(port, '127.0.0.1', () => {
  process.stdout.write(`Assistant exercise ready on http://127.0.0.1:${port} for test children ${childId} and ${siblingId}\n`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop().finally(() => process.exit(0)));
