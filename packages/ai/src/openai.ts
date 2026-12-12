import { readSse } from './sse';
import {
  providerErrorFrom,
  type ChatEvent,
  type ChatProvider,
  type ChatRequest,
  type EmbeddingProvider,
  type OcrProvider,
} from './types';

export interface OpenAIOptions {
  apiKey: string;
  baseUrl?: string;
  embeddingModel?: string;
  embeddingDimensions?: number;
  ocrModel?: string;
  fetch?: typeof fetch;
}

const OCR_PROMPT =
  'Transcribe all text on this page exactly, in reading order, as Markdown. Keep tables as Markdown tables. ' +
  'Output only the transcription. If the page has no text, output nothing.';

/** OpenAI chat (streamed, with tools), embeddings and vision OCR, over the REST API. */
export class OpenAIProvider implements ChatProvider, EmbeddingProvider, OcrProvider {
  readonly name = 'openai' as const;
  readonly embeddingModel: string;
  readonly dimensions: number;
  private readonly baseUrl: string;
  private readonly ocrModel: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: OpenAIOptions) {
    this.baseUrl = (options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '');
    this.embeddingModel = options.embeddingModel ?? 'text-embedding-3-small';
    this.dimensions = options.embeddingDimensions ?? 1536;
    this.ocrModel = options.ocrModel ?? 'gpt-6-luna';
    this.fetchImpl = options.fetch ?? fetch;
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.options.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) throw await providerErrorFrom('openai', res);
    return res;
  }

  async *chat(request: ChatRequest): AsyncIterable<ChatEvent> {
    const res = await this.post(
      '/chat/completions',
      {
        model: request.model,
        stream: true,
        stream_options: { include_usage: true },
        max_completion_tokens: request.maxOutputTokens ?? 2048,
        messages: [{ role: 'system', content: request.system }, ...request.messages],
        // GPT-6 models refuse function tools on Chat Completions while reasoning is on
        // ("Function tools with reasoning_effort are not supported"), so answers that
        // offer the edit tool run with reasoning off.
        // A title is a few words: reasoning would spend the small token budget on thinking.
        ...(request.tools?.length || request.purpose === 'title'
          ? { reasoning_effort: 'none' }
          : {}),
        ...(request.tools?.length
          ? {
              tools: request.tools.map((t) => ({
                type: 'function',
                function: { name: t.name, description: t.description, parameters: t.parameters },
              })),
            }
          : {}),
      },
      request.signal,
    );
    if (!res.body) return;
    const calls = new Map<number, { id: string; name: string; arguments: string }>();
    for await (const { data } of readSse(res.body)) {
      if (data === '[DONE]') break;
      const chunk = JSON.parse(data) as {
        choices?: {
          delta?: {
            content?: string | null;
            tool_calls?: {
              index: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }[];
          };
        }[];
        usage?: {
          prompt_tokens: number;
          completion_tokens: number;
          prompt_tokens_details?: { cached_tokens?: number };
        };
      };
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) yield { type: 'text', delta: delta.content };
      for (const call of delta?.tool_calls ?? []) {
        const entry = calls.get(call.index) ?? { id: '', name: '', arguments: '' };
        if (call.id) entry.id = call.id;
        if (call.function?.name) entry.name += call.function.name;
        if (call.function?.arguments) entry.arguments += call.function.arguments;
        calls.set(call.index, entry);
      }
      if (chunk.usage) {
        yield {
          type: 'usage',
          inputTokens: chunk.usage.prompt_tokens,
          outputTokens: chunk.usage.completion_tokens,
          cachedTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
        };
      }
    }
    for (const call of calls.values()) yield { type: 'tool_call', ...call };
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const res = await this.post(
      '/embeddings',
      { model: this.embeddingModel, input: texts, dimensions: this.dimensions },
      signal,
    );
    const body = (await res.json()) as { data: { index: number; embedding: number[] }[] };
    return body.data.sort((a, b) => a.index - b.index).map((d) => Float32Array.from(d.embedding));
  }

  async ocr(png: Buffer, signal?: AbortSignal) {
    const res = await this.post(
      '/chat/completions',
      {
        model: this.ocrModel,
        max_completion_tokens: 4096,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: OCR_PROMPT },
              {
                type: 'image_url',
                image_url: { url: `data:image/png;base64,${png.toString('base64')}` },
              },
            ],
          },
        ],
      },
      signal,
    );
    const body = (await res.json()) as {
      choices: { message: { content: string | null } }[];
      usage?: { prompt_tokens: number; completion_tokens: number };
    };
    return {
      text: body.choices[0]?.message.content?.trim() ?? '',
      inputTokens: body.usage?.prompt_tokens ?? 0,
      outputTokens: body.usage?.completion_tokens ?? 0,
    };
  }
}
