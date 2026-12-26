// Settings of the hosted tools function, read once and checked before it serves anything.
//
//   const config = loadConfig(process.env);
//   config.resource              // "https://connect.villagemetrics.com/mcp", what Claude's credential is for
//   config.resourceMetadataUrl   // where a 401 sends Claude to find the sign-in

/** Largest request body, and largest complete Lambda response, in UTF-8 bytes (the load balancer allows 1 MB). */
export const MAX_MESSAGE_BYTES = 900_000;
/** Work on one request stops this long after it arrives. */
export const WORK_BUDGET_MS = 50_000;
/** Time kept back before the function is ended, to answer with a timeout instead of nothing. */
export const RESERVE_MS = 5_000;

function httpsOrigin(env, name) {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a URL`);
  }
  if (url.protocol !== 'https:' || value !== url.origin) throw new Error(`${name} must be an https origin with no path or query`);
  return url.origin;
}

function required(env, name) {
  if (!env[name]) throw new Error(`${name} is not set`);
  return env[name];
}

function trueOrFalse(env, name) {
  const value = required(env, name);
  if (value !== 'true' && value !== 'false') throw new Error(`${name} must be true or false`);
  return value === 'true';
}

export function loadConfig(env) {
  const connectBaseUrl = httpsOrigin(env, 'CONNECT_BASE_URL');
  return {
    connectBaseUrl,
    resource: `${connectBaseUrl}/mcp`,
    resourceMetadataUrl: `${connectBaseUrl}/.well-known/oauth-protected-resource/mcp`,
    apiBaseUrl: httpsOrigin(env, 'VM_API_BASE_URL'),
    exchangeSecretParameter: required(env, 'EXCHANGE_SECRET_PARAMETER'),
    toolStateTable: required(env, 'TOOL_STATE_TABLE'),
    reportToolsEnabled: trueOrFalse(env, 'REPORT_TOOLS_ENABLED')
  };
}
