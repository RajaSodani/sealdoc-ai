export type ProviderName = 'openai' | 'anthropic' | 'fake';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** A tool the model may call, described with JSON Schema. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatRequest {
  model: string;
  system: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  maxOutputTokens?: number;
  /** What the call is for. A `title` call is short and runs without reasoning. */
  purpose?: 'answer' | 'summary' | 'title';
  signal?: AbortSignal;
}

export type ChatEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; id: string; name: string; arguments: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cachedTokens: number };

/** Chat with one vendor's models. Every call streams. */
export interface ChatProvider {
  readonly name: ProviderName;
  chat(request: ChatRequest): AsyncIterable<ChatEvent>;
}

/** Turns text into vectors for retrieval. One model per deployment: vectors must be comparable. */
export interface EmbeddingProvider {
  readonly embeddingModel: string;
  readonly dimensions: number;
  embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]>;
}

/** Reads the text in a page image. */
export interface OcrProvider {
  ocr(
    png: Buffer,
    signal?: AbortSignal,
  ): Promise<{ text: string; inputTokens: number; outputTokens: number }>;
}

/** A failure talking to a provider. `retryable` is true for rate limits and server errors. */
export class ProviderError extends Error {
  constructor(
    readonly provider: ProviderName,
    readonly status: number,
    readonly retryable: boolean,
    /** The provider's short error code, such as `model_not_found` or `invalid_api_key`. */
    readonly code: string | null = null,
  ) {
    super(`${provider} request failed with ${status}${code ? ` (${code})` : ''}`);
    this.name = 'ProviderError';
  }
}

/**
 * Builds a ProviderError from a failed response, keeping only the provider's short error
 * code (or the offending parameter's name). The message is dropped: providers can quote
 * part of the key or the request.
 */
export async function providerErrorFrom(
  provider: ProviderName,
  res: Response,
): Promise<ProviderError> {
  let code: string | null = null;
  try {
    const body = JSON.parse((await res.text()).slice(0, 4096)) as {
      error?: { code?: unknown; type?: unknown; param?: unknown };
    };
    const raw =
      body.error?.code ??
      (typeof body.error?.param === 'string' ? `param:${body.error.param}` : body.error?.type);
    if (typeof raw === 'string' && /^[A-Za-z0-9_.:-]{1,60}$/.test(raw)) code = raw;
  } catch {
    // Not JSON: the status alone has to do.
  }
  return new ProviderError(provider, res.status, res.status === 429 || res.status >= 500, code);
}
