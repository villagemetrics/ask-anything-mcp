// One conversation: a Claude model with the hosted VillageMetrics tools, and a second model that
// plays the parent from a written sheet.
//
//   const { turns, calls, pages } = await holdConversation({ models, claude, prompts, sheet, today });
//   turns   // [{ from: 'parent' | 'assistant', text }, { from: 'assistant', call: 3 }, …] in order
//   calls   // [{ number, name, input, answer, isError }]
//   pages   // [{ title, html }], every version the assistant showed
import { ToolError } from '../test/claudeStandIn.js';
import { textOf } from './models.js';

const MOST_PARENT_TURNS = 16;
const MOST_STEPS_IN_A_TURN = 60;
const END = '[END]';

const CREATE_WEB_PAGE = {
  name: 'create_web_page',
  description: 'Shows the person a web page beside the chat. html is one complete document that needs nothing else.',
  input_schema: { type: 'object', properties: { title: { type: 'string' }, html: { type: 'string' } }, required: ['title', 'html'] }
};

const plainTextOf = html => html.replace(/<(style|svg)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

export async function holdConversation({ models, claude, prompts, attachments = [], onProgress }) {
  const tools = [
    ...(await claude.tools()).map(({ name, description, inputSchema }) => ({ name, description, input_schema: inputSchema })),
    CREATE_WEB_PAGE
  ];
  const turns = [];
  const calls = [];
  const pages = [];

  async function useTool({ name, input }) {
    const call = { number: calls.length + 1, name, input };
    calls.push(call);
    turns.push({ from: 'assistant', call: call.number });
    onProgress(`call ${call.number} ${name}`);
    if (name === CREATE_WEB_PAGE.name) {
      call.isError = typeof input.html !== 'string' || !input.html.includes('</html>');
      call.answer = call.isError ? 'html must be one complete document.' : 'The page is showing.';
      if (!call.isError) pages.push(input);
      return call;
    }
    try {
      call.answer = await claude.call(name, input);
      call.isError = false;
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      call.answer = error.message;
      call.isError = true;
    }
    return call;
  }

  const history = [];
  async function assistantTurn(said) {
    history.push({ role: 'user', content: said });
    const pagesBefore = pages.length;
    const words = [];
    for (let step = 0; step < MOST_STEPS_IN_A_TURN; step++) {
      const answer = await models.ask('assistant', { system: prompts.assistant, tools, messages: history });
      history.push({ role: 'assistant', content: answer.content });
      const text = textOf(answer);
      if (text) {
        words.push(text);
        turns.push({ from: 'assistant', text });
      }
      if (answer.stop_reason === 'end_turn') {
        const shown = pages.length > pagesBefore ? `\n[Claude is showing you a page titled "${pages.at(-1).title}". It reads: ${plainTextOf(pages.at(-1).html)}]` : '';
        return words.join('\n\n') + shown;
      }
      const uses = answer.content.filter(({ type }) => type === 'tool_use');
      const results = await Promise.all(uses.map(async use => {
        const { answer: content, isError } = await useTool(use);
        return { type: 'tool_result', tool_use_id: use.id, content, is_error: isError };
      }));
      history.push({ role: 'user', content: results });
    }
    throw new Error('The assistant did not finish its turn');
  }

  let attached = false;
  const parentHistory = [{ role: 'user', content: '[The chat is open. Send your first message.]' }];
  for (let turn = 0; turn < MOST_PARENT_TURNS; turn++) {
    const firstMessage = turn === 0 && prompts.firstMessage;
    const content = firstMessage ? [{ type: 'text', text: firstMessage }]
      : (await models.ask('parent', { system: prompts.parent, messages: parentHistory })).content;
    let said = textOf({ content });
    parentHistory.push({ role: 'assistant', content });
    if (said.includes(END)) {
      if (attachments.length && !attached) throw new Error('The parent did not attach the case files');
      return { turns, calls, pages };
    }
    if (said.includes('[ATTACH]')) {
      if (attached || !attachments.length) throw new Error('Unexpected file attachment');
      said = said.replace('[ATTACH]', '').trim();
      turns.push({ from: 'parent', text: said, attachments });
      const documents = attachments.map(({ file, text }) => `[Attached file: ${file}]\n${text}\n[End attached file]`).join('\n\n');
      parentHistory.push({ role: 'user', content: await assistantTurn(`${said}\n\n${documents}`) });
      attached = true;
      continue;
    }
    turns.push({ from: 'parent', text: said });
    onProgress(`parent: ${said.slice(0, 100)}`);
    parentHistory.push({ role: 'user', content: await assistantTurn(said) });
  }
  throw new Error('The conversation did not end');
}
