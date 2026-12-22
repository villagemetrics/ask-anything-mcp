// The service secret the function shows the API when it exchanges Claude's credential. It is one
// SSM SecureString per account, read by name and kept for a few minutes; a rejected exchange
// reads it again in case it was rotated.
//
//   const secret = createExchangeSecret({ parameterName: '/vm/secrets/assistant_connection_exchange_secret' });
//   await secret.current();   // the secret to send
//   await secret.refresh();   // after the API answers 403
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';

const KEEP_MS = 5 * 60 * 1000;

export function createExchangeSecret({ parameterName, ssm = new SSMClient({}) }) {
  let value;
  let readAt = 0;

  async function refresh() {
    const result = await ssm.send(new GetParameterCommand({ Name: parameterName, WithDecryption: true }));
    // During a rotation the parameter holds two secrets separated by a comma. The API accepts
    // either; the function sends the first.
    const first = String(result.Parameter?.Value || '').split(',')[0].trim();
    if (!first) throw new Error('The exchange secret parameter is empty');
    value = first;
    readAt = Date.now();
    return value;
  }

  return {
    refresh,
    current: async () => (value && Date.now() - readAt < KEEP_MS ? value : refresh())
  };
}
