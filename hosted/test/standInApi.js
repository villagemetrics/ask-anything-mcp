// An HTTPS server in place of the VillageMetrics API, for tests that run the hosted function's
// own HTTP clients. Its certificate is made for the run, and the function is given an agent that
// trusts only it.
//
//   const api = await startStandInApi(({ method, path, query, authorization, body }) => ({ status: 200, body: {} }));
//   createHostedHandler({ config: { ...config, apiBaseUrl: api.url }, httpsAgent: api.httpsAgent, ... });
//   api.requests                 // every request it received, in order; clear it with api.requests.length = 0
//   await api.stop();
//
// An answer of 'no_reply' drops the connection, and no answer at all is a 404. It proves what the
// function sends and how it takes an answer. What the real API answers is proved in the api repository.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A certificate for 127.0.0.1, made for this run and kept only in memory. */
function localCertificate() {
  const directory = mkdtempSync(join(tmpdir(), 'stand-in-api-'));
  const [key, cert] = ['key.pem', 'cert.pem'].map(name => join(directory, name));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1',
      '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'pipe' });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(directory, { recursive: true });
  }
}

export async function startStandInApi(answer) {
  const certificate = localCertificate();
  const requests = [];
  const server = https.createServer(certificate, (req, res) => {
    let text = '';
    req.on('data', chunk => { text += chunk; });
    req.on('end', async () => {
      const { pathname, searchParams } = new URL(req.url, 'https://127.0.0.1');
      const request = {
        method: req.method, path: pathname, query: Object.fromEntries(searchParams),
        authorization: req.headers.authorization, body: text ? JSON.parse(text) : undefined
      };
      requests.push(request);
      let answered;
      try {
        answered = await answer(request);
      } catch (error) {
        // A fault in the test's own answer must not look like an API outage.
        console.error('The stand-in API could not answer', request.method, request.path, error);
        throw error;
      }
      if (answered === 'no_reply') return req.socket.destroy();
      const { status = 200, body, headers = {} } = answered || { status: 404, body: { error: 'Not found' } };
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const httpsAgent = new https.Agent({ ca: certificate.cert });
  return {
    url: `https://127.0.0.1:${server.address().port}`,
    httpsAgent,
    requests,
    stop: () => new Promise(resolve => { httpsAgent.destroy(); server.close(resolve); })
  };
}
