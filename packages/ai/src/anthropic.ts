import { readSse } from './sse';
import { ProviderError, type ChatEvent, type ChatProvider, type ChatRequest } from './types';

export interface AnthropicOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** Anthropic Messages API chat, streamed, with tools. Embeddings and OCR come from another provider. */
export class AnthropicProvider implements ChatProvider {
  readonly name = 'anthropic' as const;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: AnthropicOptions) {
    this.baseUrl = (options.baseUrl ?? 'https://api.anthropic.com/v1').replace(/\/$/, '');
    this.fetchImpl = options.fetch ?? fetch;
  }

  async *chat(request: ChatRequest): AsyncIterable<ChatEvent> {
    const res = await this.fetchImpl(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': this.options.apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: request.model,
        max_tokens: request.maxOutputTokens ?? 2048,
        stream: true,
        system: request.system,
        messages: request.messages,
        ...(request.tools?.length
          ? {
              tools: request.tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.parameters,
              })),
            }
          : {}),
      }),
      ...(request.signal ? { signal: request.signal } : {}),
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new ProviderError('anthropic', res.status, res.status === 429 || res.status >= 500);
    }
    let inputTokens = 0;
    let cachedTokens = 0;
    let outputTokens = 0;
    const tools = new Map<number, { id: string; name: string; arguments: string }>();
    for await (const { event, data } of readSse(res.body)) {
      const body = JSON.parse(data) as {
        index?: number;
        message?: { usage?: { input_tokens?: number; cache_read_input_tokens?: number } };
        content_block?: { type: string; id?: string; name?: string };
        delta?: { type?: string; text?: string; partial_json?: string };
        usage?: { output_tokens?: number };
      };
      if (event === 'message_start') {
        inputTokens = body.message?.usage?.input_tokens ?? 0;
        cachedTokens = body.message?.usage?.cache_read_input_tokens ?? 0;
      } else if (event === 'content_block_start' && body.content_block?.type === 'tool_use') {
        tools.set(body.index ?? 0, {
          id: body.content_block.id ?? '',
          name: body.content_block.name ?? '',
          arguments: '',
        });
      } else if (event === 'content_block_delta') {
        if (body.delta?.type === 'text_delta' && body.delta.text)
          yield { type: 'text', delta: body.delta.text };
        if (body.delta?.type === 'input_json_delta') {
          const tool = tools.get(body.index ?? 0);
          if (tool) tool.arguments += body.delta.partial_json ?? '';
        }
      } else if (event === 'message_delta') {
        outputTokens = body.usage?.output_tokens ?? outputTokens;
      } else if (event === 'error') {
        throw new ProviderError('anthropic', 500, true);
      }
    }
    for (const tool of tools.values()) yield { type: 'tool_call', ...tool };
    yield { type: 'usage', inputTokens, outputTokens, cachedTokens };
  }
}
