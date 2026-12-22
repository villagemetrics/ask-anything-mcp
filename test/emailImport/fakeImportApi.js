// An in-memory stand-in for the VillageMetrics API, installed as the axios adapter of the
// import tools' API client. It answers the routes the import uses and records every request,
// so a test can read exactly what crossed to the API and script the answers that are hard to
// get from a real one (a timeout, a busy original, a saturated child).
//
// It proves what the package sends and how it reacts to an answer. It does not prove the
// real API returns these answers: hosted/test/live/hostedEmailImportLiveApi.js does that.
//
//   const fake = new FakeImportApi({ childId, parentsAndGuardians });
//   fake.install(apiClient);
//   fake.script('add', { status: 503, data: { code: 'EMAIL_IMPORT_BUSY', saved: false } }, 'no_reply');
//   fake.requests            // [{ route: 'check' | 'add' | 'children', body }]
import * as identity from '../../src/emailImport/identity.js';

export class FakeImportApi {
  constructor({ childId, childName = 'Maya Thompson', preferredName = 'Maya', parentsAndGuardians = [], permissionVersion = 'pv-1' }) {
    this.childId = childId;
    this.children = [{ childId, fullName: childName, preferredName, nicknames: [] }];
    // What the API answers an import start with: the parents and guardians it chose itself.
    this.parentsAndGuardians = parentsAndGuardians;
    this.permissionVersion = permissionVersion;
    this.requests = [];
    this.scripts = { check: [], add: [], children: [] };
    // Keys of saved originals, and the entry each attempt created.
    this.savedKeys = new Set();
    this.attempts = new Map();
  }

  install(apiClient) {
    apiClient.client.defaults.adapter = config => this.handle(config);
    return this;
  }

  /** Queue answers for a route, used before its default behavior: an answer object, 'no_reply', or a function of the body. */
  script(route, ...answers) {
    this.scripts[route].push(...answers);
    return this;
  }

  requestsTo(route) {
    return this.requests.filter(request => request.route === route);
  }

  /** Mark an email as already in the journal (or deleted), by the keys the package would compute for it. */
  save({ senderAddress, subject, arrivedAt, internetMessageId }) {
    if (internetMessageId) this.savedKeys.add(identity.exactKey(this.childId, identity.normalizeMessageId(internetMessageId)));
    this.savedKeys.add(identity.nearKey(this.childId, senderAddress, subject, arrivedAt));
  }

  async handle(config) {
    const route = this.routeOf(config);
    const body = config.data === undefined ? undefined : JSON.parse(config.data);
    this.requests.push({ route, body, timeout: config.timeout });
    if (config.signal?.aborted) throw Object.assign(new Error('canceled'), { code: 'ERR_CANCELED', config });

    const scripted = this.scripts[route].shift();
    const answer = typeof scripted === 'function' ? await scripted(body, config) : scripted;
    if (answer === 'no_reply') throw Object.assign(new Error('timeout of 25000ms exceeded'), { code: 'ECONNABORTED', config });
    const { status, data, headers = {} } = answer || this.defaultAnswer(route, body);
    const response = { status, data, headers, config, statusText: String(status) };
    if (config.validateStatus && !config.validateStatus(status)) {
      throw Object.assign(new Error(`Request failed with status code ${status}`), { response, config });
    }
    return response;
  }

  routeOf(config) {
    const method = config.method.toLowerCase();
    if (method === 'get' && config.url === '/v1/children/me/all') return 'children';
    if (method === 'post' && config.url === `/v1/children/${this.childId}/journal/email-imports/check`) return 'check';
    if (method === 'post' && config.url === `/v1/children/${this.childId}/journal/email-imports`) return 'add';
    throw new Error(`The fake API has no route for ${method} ${config.url}`);
  }

  defaultAnswer(route, body) {
    if (route === 'children') return { status: 200, data: { parentChildren: this.children, caregiverChildren: [] } };
    if (route === 'check') {
      const isSaved = candidate => [candidate.exactKey, ...candidate.nearKeys].some(key => this.savedKeys.has(key));
      return { status: 200, data: {
        results: body.candidates.map(candidate => ({ status: isSaved(candidate) ? 'omit' : 'new' })),
        permissionVersion: this.permissionVersion,
        // Only the empty check that starts an import carries the addresses.
        ...(body.candidates.length === 0 ? { parentsAndGuardians: this.parentsAndGuardians } : {})
      } };
    }
    // An addition: replay the same attempt, omit a saved original, otherwise save it.
    const replay = this.attempts.get(body.attemptId);
    if (replay) return { status: 200, data: { ...replay, analysis: 'pending' } };
    const nearKeys = identity.windowNearKeys(this.childId, body.senderAddress, body.subject, body.arrivedAt);
    if ((body.exactKey && this.savedKeys.has(body.exactKey)) || nearKeys.some(key => this.savedKeys.has(key))) {
      return { status: 200, data: { status: 'omit' } };
    }
    if (body.exactKey) this.savedKeys.add(body.exactKey);
    this.savedKeys.add(nearKeys[2]);
    const created = { status: 'added', journalEntryId: `journal_entry_${this.attempts.size + 1}`, date: body.arrivedAt.slice(0, 10) };
    this.attempts.set(body.attemptId, created);
    return { status: 201, data: { ...created, analysis: 'pending' } };
  }
}
