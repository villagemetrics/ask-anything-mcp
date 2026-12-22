// What the tests use in place of Claude and the load balancer: requests shaped as the load
// balancer hands them to the function, and the MCP SDK's own client speaking through them.
//
//   const response = await handle(albEvent('POST', rpc('tools/list'), { authorization: `Bearer ${token}` }));
//   const claude = await connectClaude(handle, () => tokens.access_token, 'legacy');   // or 'auto' for 2026-07-28
//   const answer = await claude.call('list_children');     // the tool's text, or throws ToolError
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const BASE_HEADERS = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' };

/** A load-balancer event with multi-value headers. A header given as an array is sent that many times; null leaves it out. */
export function albEvent(method, body, headers = {}, path = '/mcp') {
  const multiValueHeaders = {};
  for (const [name, value] of Object.entries({ ...BASE_HEADERS, ...headers })) {
    if (value !== null && value !== undefined) multiValueHeaders[name.toLowerCase()] = [].concat(value);
  }
  return {
    requestContext: { elb: { targetGroupArn: 'arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/vm-hosted-tools-tg/0' } },
    httpMethod: method,
    path,
    multiValueQueryStringParameters: {},
    multiValueHeaders,
    body: body === undefined || body === null ? '' : typeof body === 'string' ? body : JSON.stringify(body),
    isBase64Encoded: false
  };
}

let nextId = 1;
export const rpc = (method, params) => ({ jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) });
export const header = (response, name) => response.multiValueHeaders[name]?.[0];

export class ToolError extends Error {}

/** A fetch that goes through the function's handler as the load balancer would. */
export function albFetch(handle, accessToken) {
  return async (url, init = {}) => {
    const headers = {};
    new Headers(init.headers).forEach((value, name) => { headers[name] = value; });
    const token = accessToken();
    if (token) headers.authorization = `Bearer ${token}`;
    const body = init.body === undefined || init.body === null ? null : typeof init.body === 'string' ? init.body : Buffer.from(init.body).toString('utf8');
    const response = await handle(albEvent(init.method || 'GET', body, headers, new URL(url).pathname));
    const answered = new Headers();
    for (const [name, values] of Object.entries(response.multiValueHeaders)) for (const value of values) answered.append(name, value);
    return new Response(response.body || null, { status: response.statusCode, headers: answered });
  };
}

/** Claude's MCP client, on the earlier protocol ('legacy') or the 2026-07-28 one ('auto'). */
export async function connectClaude(handle, accessToken, mode, address = 'https://connect-dev.villagemetrics.com/mcp') {
  const client = new Client({ name: 'claude-stand-in', version: '1.0.0' }, { versionNegotiation: { mode } });
  await client.connect(new StreamableHTTPClientTransport(new URL(address), { fetch: albFetch(handle, accessToken) }));
  return {
    client,
    tools: async () => (await client.listTools()).tools,
    /** The tool's answer as text. A tool error throws ToolError with the text. */
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      const answer = result.content.map(part => part.text).join('');
      if (result.isError) throw new ToolError(answer);
      return answer;
    },
    close: () => client.close()
  };
}
