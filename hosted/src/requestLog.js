// One line per request, holding only what an operator may see: counts, duration, encoded sizes
// and the outcome. Never arguments, results, identities, headers, cookies, codes or secrets.
//
//   const log = createRequestLog();
//   log({ method: 'POST', status: 200, outcome: 'served', era: 'modern', tool: 'list_children', durationMs: 412, requestBytes: 96, responseBytes: 833 });
const FIELDS = ['method', 'status', 'outcome', 'era', 'rpc', 'tool', 'toolOutcome', 'durationMs', 'requestBytes', 'responseBytes', 'errorName', 'uncountedGuideError'];

export function createRequestLog(write = line => process.stdout.write(line + '\n')) {
  return record => {
    const line = { time: new Date().toISOString(), event: 'hosted_tools_request' };
    for (const field of FIELDS) if (record[field] !== undefined) line[field] = record[field];
    write(JSON.stringify(line));
  };
}
