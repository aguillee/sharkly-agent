// Conversation loop with Claude: read-only tools plus a final answer that must
// match a schema. It knows nothing about orders, money or Hedera.

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';

export class LlmError extends Error {}

export function createLlm({ apiKey, model, client = new Anthropic({ apiKey }) }) {
  /**
   * @param tools   { name: { description, input (zod object), run(input) } }
   *                A tool can return { blocks } to answer with images.
   * @param output  zod schema of the final answer
   * @param onCall  called after every tool call with { tool, input, result, error }
   */
  async function run({ system, messages, tools = {}, output, effort = 'medium', maxTurns = 12, onCall = () => {} }) {
    const history = [...messages];
    const request = {
      model,
      max_tokens: 16000,
      system,
      cache_control: { type: 'ephemeral' },
      output_config: { effort, format: zodOutputFormat(output) },
      tools: Object.entries(tools).map(([name, tool]) => {
        const { $schema, ...input_schema } = z.toJSONSchema(tool.input);
        return { name, description: tool.description, input_schema };
      }),
    };
    const usage = { input: 0, output: 0, cached: 0 };

    for (let turn = 0; turn < maxTurns; turn++) {
      const response = await client.messages.create({ ...request, messages: history });
      usage.input += response.usage.input_tokens + (response.usage.cache_creation_input_tokens ?? 0);
      usage.cached += response.usage.cache_read_input_tokens ?? 0;
      usage.output += response.usage.output_tokens;

      if (response.stop_reason === 'refusal') throw new LlmError('The model declined this request.');
      if (response.stop_reason === 'max_tokens') throw new LlmError('The model answer was cut off.');

      if (response.stop_reason !== 'tool_use') {
        const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          throw new LlmError('The model answer was not valid JSON.');
        }
        const parsed = output.safeParse(json);
        if (!parsed.success) throw new LlmError(`Unexpected model answer: ${parsed.error.issues[0].message}`);
        return { answer: parsed.data, usage };
      }

      history.push({ role: 'assistant', content: response.content });
      const calls = response.content.filter((b) => b.type === 'tool_use');
      const results = await Promise.all(
        calls.map(async (call) => {
          const tool = tools[call.name];
          const input = tool?.input.safeParse(call.input);
          try {
            if (!tool) throw new Error(`Unknown tool ${call.name}`);
            if (!input.success) throw new Error(`Invalid input: ${input.error.issues[0].message}`);
            const result = await tool.run(input.data);
            onCall({ tool: call.name, input: input.data, result });
            return { type: 'tool_result', tool_use_id: call.id, content: result?.blocks ?? JSON.stringify(result) };
          } catch (err) {
            onCall({ tool: call.name, input: call.input, error: err.message });
            return { type: 'tool_result', tool_use_id: call.id, content: err.message, is_error: true };
          }
        }),
      );
      history.push({ role: 'user', content: results });
    }
    throw new LlmError('The model used too many steps.');
  }

  return { run };
}
