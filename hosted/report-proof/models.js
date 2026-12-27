// The models a report run uses, all through Bedrock in the development account, and what they cost.
//
//   const models = createModels();
//   const answer = await models.ask('assistant', { system, messages, tools });
//   models.spent()      // dollars so far, at Bedrock's prices
import { AnthropicBedrock } from '@anthropic-ai/bedrock-sdk';

// The maker is not the largest model, so that a good report doesn't depend on one.
const ROLES = {
  assistant: { model: 'us.anthropic.claude-sonnet-5-6', effort: 'medium', maxTokens: 64000, input: 2.2, output: 11 },
  parent: { model: 'us.anthropic.claude-sonnet-5-6', effort: 'low', maxTokens: 4000, input: 2.2, output: 11 },
  reviewer: { model: 'us.anthropic.claude-opus-5-5', effort: 'high', maxTokens: 64000, input: 4.4, output: 22 }
};
const CACHE_WRITE = 1.25;
const CACHE_READ = 0.1;

export function createModels() {
  const client = new AnthropicBedrock({ awsRegion: 'us-east-1', maxRetries: 6, timeout: 20 * 60 * 1000 });
  let dollars = 0;
  return {
    async ask(role, request) {
      const { model, effort, maxTokens, input, output } = ROLES[role];
      const answer = await client.messages.stream({
        model, max_tokens: maxTokens, thinking: { type: 'adaptive' }, output_config: { effort }, cache_control: { type: 'ephemeral' }, ...request
      }).finalMessage();
      const { usage } = answer;
      dollars += ((usage.input_tokens + CACHE_WRITE * (usage.cache_creation_input_tokens || 0) + CACHE_READ * (usage.cache_read_input_tokens || 0)) * input
        + usage.output_tokens * output) / 1e6;
      if (!['end_turn', 'tool_use'].includes(answer.stop_reason)) throw new Error(`The ${role} model stopped with ${answer.stop_reason}`);
      return answer;
    },
    spent: () => dollars
  };
}

export const textOf = answer => answer.content.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n').trim();
