// The load balancer's Lambda event, in and out. The target group must have multi-value headers
// on: that is the only way to see a header sent twice.
//
//   const incoming = readAlbEvent(event);     // { method, path, headers: Map<name, string[]>, body: Buffer }
//   const request = toWebRequest(incoming, 'https://connect.villagemetrics.com/mcp');
//   return albResponse(200, { 'content-type': 'application/json' }, '{"ok":true}');
const STATUS_TEXT = {
  200: 'OK', 202: 'Accepted', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found',
  405: 'Method Not Allowed', 406: 'Not Acceptable', 413: 'Content Too Large', 415: 'Unsupported Media Type',
  500: 'Internal Server Error', 503: 'Service Unavailable', 504: 'Gateway Timeout'
};

// What the protocol handlers may see. Claude's credential is deliberately not among them: it is
// exchanged once and goes nowhere else.
const FORWARDED_HEADERS = ['accept', 'content-type', 'mcp-protocol-version', 'mcp-method', 'mcp-name', 'mcp-session-id', 'last-event-id'];

export function readAlbEvent(event) {
  if (!event?.multiValueHeaders) throw new Error('The load balancer target group must send multi-value headers');
  const headers = new Map();
  for (const [name, values] of Object.entries(event.multiValueHeaders)) {
    const key = name.toLowerCase();
    headers.set(key, [...(headers.get(key) || []), ...(values || [])]);
  }
  const body = event.body ? Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8') : Buffer.alloc(0);
  return { method: String(event.httpMethod || '').toUpperCase(), path: event.path, headers, body };
}

export function toWebRequest(incoming, url) {
  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    for (const value of incoming.headers.get(name) || []) headers.append(name, value);
  }
  const hasBody = incoming.method === 'POST';
  return new Request(url, { method: incoming.method, headers, body: hasBody ? incoming.body : undefined });
}

export function albResponse(status, headers = {}, body = '') {
  const multiValueHeaders = {};
  for (const [name, value] of Object.entries(headers)) multiValueHeaders[name.toLowerCase()] = [String(value)];
  return {
    statusCode: status,
    statusDescription: `${status} ${STATUS_TEXT[status] || ''}`.trim(),
    isBase64Encoded: false,
    multiValueHeaders,
    body
  };
}

/** The complete response as Lambda sends it to the load balancer, in bytes. */
export function encodedSize(response) {
  return Buffer.byteLength(JSON.stringify(response), 'utf8');
}
