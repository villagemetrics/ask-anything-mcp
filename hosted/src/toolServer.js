// The MCP server for one request: the same tool core the installed server ran, bound to this
// request's approval and its short-lived API credential. The 2026-07-28 handler and the earlier
// protocol's transport both get their server from this one factory.
//
//   const server = createToolServer({ config, selectionStore, httpsAgent }, scope);
//   // scope: { grant, deadlineEpochMs, receivedAt, record } — made per request, never kept
import { readFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/server';
import { ToolRegistry } from '../../src/tools/registry.js';
import { VMApiClient } from '../../src/clients/vmApiClient.js';
import { HostedSessionManager } from './hostedSession.js';
import { MAX_MESSAGE_BYTES } from './config.js';

const packageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

// Tools that work without a selected child. Every other tool reads the stored selection first.
const NO_CHILD_NEEDED = new Set(['list_children', 'select_child', 'get_version_info', 'get_product_help', 'submit_product_feedback']);
// Room left in the response for the protocol envelope and the HTTP headers.
const ENVELOPE_BYTES = 4_000;
export const TIMEOUT_MESSAGE = 'This request ran out of time. Try again.';
export const TOO_LARGE_MESSAGE = 'This answer is too large to send in one piece. Ask for a shorter date range or fewer results.';

const text = (value, isError) => ({ content: [{ type: 'text', text: value }], ...(isError ? { isError: true } : {}) });
// The result is JSON inside the HTTP body, which is itself a JSON string inside the Lambda response.
const sentSize = result => Buffer.byteLength(JSON.stringify(JSON.stringify(result)), 'utf8');

export function createToolServer({ config, selectionStore, httpsAgent }, scope, era) {
  const { grant, deadlineEpochMs, receivedAt, record } = scope;
  record.era = era;
  const deadline = new AbortController();
  const apiOptions = {
    tokenType: 'delegated',
    delegatedToken: grant.apiToken,
    apiBaseUrl: config.apiBaseUrl,
    httpsAgent,
    call: { signal: deadline.signal, deadlineEpochMs }
  };
  const sessions = new HostedSessionManager({ connectionId: grant.connectionId, selectionStore, apiClient: new VMApiClient(apiOptions) });
  const sessionId = sessions.open();
  // No auto-updater: nothing here is installed on anyone's computer.
  const registry = new ToolRegistry(sessions, null, apiOptions, {}, null);

  const server = new Server({ name: 'villagemetrics', version: packageJson.version }, { capabilities: { tools: {} } });

  server.setRequestHandler('tools/list', async () => {
    record.rpc = 'tools/list';
    return { tools: registry.getToolDefinitions() };
  });

  server.setRequestHandler('tools/call', async (request, ctx) => {
    record.rpc = 'tools/call';
    const { name, arguments: args = {} } = request.params;
    const known = registry.tools.has(name);
    record.tool = known ? name : 'unknown';
    const signal = ctx?.mcpReq?.signal ? AbortSignal.any([deadline.signal, ctx.mcpReq.signal]) : deadline.signal;

    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        deadline.abort();
        reject(Object.assign(new Error(TIMEOUT_MESSAGE), { timedOut: true }));
      }, Math.max(0, deadlineEpochMs - Date.now()));
    });
    try {
      const result = await Promise.race([timeout, (async () => {
        if (known && !NO_CHILD_NEEDED.has(name)) await sessions.loadSelection(sessionId);
        return registry.executeTool(name, args, sessionId, { signal, receivedAt });
      })()]);
      const answer = text(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
      if (sentSize(answer) > MAX_MESSAGE_BYTES - ENVELOPE_BYTES) {
        // Never cut an answer short and never pass a partial one off as whole.
        record.toolOutcome = 'too_large';
        return text(`Error: ${TOO_LARGE_MESSAGE}`, true);
      }
      record.toolOutcome = 'ok';
      return answer;
    } catch (error) {
      record.toolOutcome = error.timedOut ? 'timeout' : 'error';
      return text(`Error: ${error.message}`, true);
    } finally {
      clearTimeout(timer);
    }
  });

  return server;
}
