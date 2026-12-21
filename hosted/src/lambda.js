// Lambda entry of the hosted tools function (handler: hosted/src/lambda.handler), behind the
// shared load balancer at connect.villagemetrics.com/mcp. Settings are checked here, before the
// first request; a missing one stops the function from starting.
import { muteToolLogs } from '../../src/utils/logger.js';
import { loadConfig } from './config.js';
import { createExchangeSecret } from './exchangeSecret.js';
import { createExchangeClient } from './exchange.js';
import { createSelectionStore } from './selectionStore.js';
import { createImportRows } from './importRows.js';
import { createCallStore } from './callStore.js';
import { createRequestLog } from './requestLog.js';
import { createHostedHandler } from './httpHandler.js';

muteToolLogs();
const config = loadConfig(process.env);
const secret = createExchangeSecret({ parameterName: config.exchangeSecretParameter });
const handle = createHostedHandler({
  config,
  exchange: createExchangeClient({ apiBaseUrl: config.apiBaseUrl, resource: config.resource, secret }),
  selectionStore: createSelectionStore({ tableName: config.toolStateTable }),
  importRows: createImportRows({ tableName: config.toolStateTable }),
  callStore: createCallStore({ tableName: config.toolStateTable }),
  log: createRequestLog()
});

export const handler = (event, context) => handle(event, context);
