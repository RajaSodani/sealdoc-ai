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
  ) {
    super(`${provider} request failed with ${status}`);
    this.name = 'ProviderError';
  }
}
