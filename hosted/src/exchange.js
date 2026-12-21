// Exchanges Claude's credential, once per request, for an API credential that lasts at most a
// minute. Only the API that issued Claude's credential ever receives it, and nothing else in the
// function sees it. The function's own secret grants no access to any family by itself.
//
//   const exchange = createExchangeClient({ apiBaseUrl, resource, secret });
//   const answer = await exchange(subjectToken, { timeoutMs });
//   answer.outcome   // 'granted' (answer.grant) | 'invalid' (answer.approvalEnded) | 'rejected' | 'unavailable'
import axios from 'axios';

const SERVICE_NAME = 'hosted-tools';
const DELEGATED_TOKEN = /^vmc_dt_[A-Za-z0-9_-]{43}$/;

export function createExchangeClient({ apiBaseUrl, resource, secret, httpsAgent }) {
  const client = axios.create({
    baseURL: apiBaseUrl,
    maxRedirects: 0,
    httpsAgent,
    validateStatus: () => true,
    headers: { 'Content-Type': 'application/json' }
  });

  async function post(subjectToken, password, timeoutMs) {
    return client.post('/v1/assistant-connection/exchange', { subjectToken, resource },
      { auth: { username: SERVICE_NAME, password }, timeout: timeoutMs });
  }

  return async function exchange(subjectToken, { timeoutMs }) {
    const startedAt = Date.now();
    let response;
    try {
      response = await post(subjectToken, await secret.current(), timeoutMs);
      if (response.status === 403) {
        // The secret may have been rotated since this instance read it.
        response = await post(subjectToken, await secret.refresh(), Math.max(1, timeoutMs - (Date.now() - startedAt)));
      }
    } catch {
      return { outcome: 'unavailable' };
    }
    if (response.status === 401) return { outcome: 'invalid', approvalEnded: response.data?.approvalEnded === true };
    if (response.status === 403) return { outcome: 'rejected' };
    const grant = response.data;
    if (response.status !== 200 || !DELEGATED_TOKEN.test(grant?.apiToken) || typeof grant.connectionId !== 'string' ||
        !Number.isFinite(grant.expiresIn) || grant.expiresIn <= 0) {
      return { outcome: 'unavailable' };
    }
    return {
      outcome: 'granted',
      grant: {
        apiToken: grant.apiToken,
        // Counted from before the request was sent, so it is never later than the API's own time.
        expiresAtEpochMs: startedAt + grant.expiresIn * 1000,
        connectionId: grant.connectionId,
        allowChanges: grant.allowChanges === true,
        permissionVersion: grant.permissionVersion,
        timeZone: grant.timeZone ?? null
      }
    };
  };
}
