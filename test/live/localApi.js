// The VillageMetrics API, loaded from a checkout beside this one and served in this process.
//
//   const local = await startLocalApi();          // needs VM_API_CHECKOUT and AWS_PROFILE=vmdev
//   const lindsey = await local.registerUser();
//   const childId = await local.createChild(lindsey, 'Maya Thompson', 'Maya');
//   await local.joinVillage(lindsey, childId, sam, 'parentGuardian');
//   await local.giveToken(lindsey);                // lindsey.mcpToken, changes switch on
//   const https = await local.serveHttps();        // { url, certificatePath } for the stdio server
//   await local.stop();
//
// The live suites use it to run the import tools against a branch of the API before that
// branch is deployed anywhere. The API reads and writes the real development tables and
// bucket, so every child made here is a test child and is erased by the suite that made it.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export async function startLocalApi() {
  const checkout = process.env.VM_API_CHECKOUT;
  if (!checkout) throw new Error('Set VM_API_CHECKOUT to a checkout of the VillageMetrics API that has the email import routes, with its dependencies installed.');
  if (!process.env.AWS_PROFILE) throw new Error('Export AWS_PROFILE=vmdev: the API reads its configuration and the development tables.');
  const apiRoot = resolve(checkout);
  const apiRequire = createRequire(join(apiRoot, 'index.js'));
  apiRequire('dotenv').config({ path: join(apiRoot, '.env.dev') });
  if (process.env.AWS_ENV !== 'dev') throw new Error(`This writes test data and runs only against development, not AWS_ENV=${process.env.AWS_ENV}.`);
  await apiRequire('./ssmConfig').initializeConfig();

  const request = apiRequire('supertest');
  const authHelpers = apiRequire('./test/helpers/authHelpers');
  const s3Utils = apiRequire('./utils/s3Utils');
  const originalGate = process.env.EMAIL_IMPORT_ENABLED;
  const setGate = enabled => { process.env.EMAIL_IMPORT_ENABLED = enabled ? 'true' : 'false'; };
  setGate(true);

  const app = await apiRequire('./index').initializeApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise(done => server.once('listening', done));
  const closers = [];

  const as = (user, call) => call.set('Authorization', `Bearer ${user.authToken}`).set('x-test-user', 'true');
  const ok = (response, status = 200) => {
    if (response.status !== status) throw new Error(`Expected ${status}, got ${response.status}: ${JSON.stringify(response.body)}`);
    return response.body;
  };
  const setSwitch = async (user, allowChanges) => {
    const current = ok(await as(user, request(server).get('/v1/mcp/token')));
    return ok(await as(user, request(server).patch('/v1/mcp/token/changes'))
      .send({ allowChanges, permissionVersion: current.permissionVersion }));
  };

  return {
    apiRequire, request, server, s3Utils, as, ok, setGate, setSwitch,
    baseUrl: `http://127.0.0.1:${server.address().port}`,

    registerUser: () => authHelpers.createFullyRegisteredUser(server),

    async createChild(user, fullName, preferredName) {
      return ok(await as(user, request(server).post('/v1/children'))
        .send({ fullName, preferredName, conditions: ['autismSpectrumDisorder'] }), 201).childId;
    },

    /** Invites a registered user to the child's village and accepts as them. */
    async joinVillage(parent, childId, user, caregiverType, name = 'Village Member') {
      const invite = await as(parent, request(server).post(`/v1/children/${childId}/village`))
        .send({ email: user.email, name, caregiverType,
          permissions: ['viewJournalNotes', 'viewBehaviorData', 'contributeData'], permissionsAcknowledged: true });
      ok(invite, 201);
      await authHelpers.acceptVillageInvite(server, childId, invite, user.authToken);
    },

    /** A personal MCP token with its changes switch on. Only a parent or guardian can have one. */
    async giveToken(user) {
      user.mcpToken = ok(await as(user, request(server).post('/v1/mcp/token')).send({ expirationDays: 90, consentAccepted: true })).token;
      await setSwitch(user, true);
    },

    eraseChild: (parent, childId) => as(parent, request(server).delete(`/v1/children/${childId}`)),

    /** The child's stored journal entries. */
    async storedEntries(childId) {
      const keys = (await s3Utils.listObjects(`children/${childId}/track-data/`))
        .filter(key => key.endsWith('.json') && key.includes('/journal-entries/'));
      return Promise.all(keys.map(key => s3Utils.getJsonObject(key)));
    },

    /**
     * Serves the same API over HTTPS behind a certificate made for this run, because the MCP
     * server refuses any other scheme. `observe(request, body)` sees each request it carries.
     * `intercept(request)` may answer a request itself, with `{ status, body, headers }`, in
     * place of the API: the way to give the server a failure the real API will not produce on demand.
     * It may be async: the request waits for it, which is how a test changes something between
     * two requests of one tool call.
     */
    async serveHttps(observe, intercept) {
      const directory = mkdtempSync(join(tmpdir(), 'vm-local-api-'));
      const keyPath = join(directory, 'key.pem');
      const certificatePath = join(directory, 'cert.pem');
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
        '-addext', 'subjectAltName=DNS:localhost', '-keyout', keyPath, '-out', certificatePath], { stdio: 'ignore' });
      const handle = app.callback();
      const tlsServer = createHttpsServer({ key: readFileSync(keyPath), cert: readFileSync(certificatePath) }, async (incoming, outgoing) => {
        // The parser delivers the body in the same turn as the request, before an async
        // interceptor settles, so it is copied from the first moment. Listening for 'data'
        // instead would start the stream flowing before the API's own body parser reads it.
        const chunks = [];
        let ended = false;
        let report;
        const push = incoming.push;
        incoming.push = function (chunk, ...rest) {
          if (chunk === null) {
            ended = true;
            report?.();
          } else chunks.push(Buffer.from(chunk));
          return push.call(this, chunk, ...rest);
        };
        const answer = await intercept?.(incoming);
        if (answer) {
          incoming.resume();
          outgoing.writeHead(answer.status, { 'Content-Type': 'application/json', ...answer.headers });
          return outgoing.end(JSON.stringify(answer.body ?? {}));
        }
        if (observe) {
          report = () => observe(incoming, Buffer.concat(chunks).toString('utf8'));
          if (ended) report();
        }
        handle(incoming, outgoing);
      });
      tlsServer.listen(0, '127.0.0.1');
      await new Promise(done => tlsServer.once('listening', done));
      closers.push(() => { tlsServer.close(); rmSync(directory, { recursive: true, force: true }); });
      return { url: `https://localhost:${tlsServer.address().port}`, certificatePath };
    },

    stop() {
      if (originalGate === undefined) delete process.env.EMAIL_IMPORT_ENABLED;
      else process.env.EMAIL_IMPORT_ENABLED = originalGate;
      for (const close of closers) close();
      server.close();
    }
  };
}
