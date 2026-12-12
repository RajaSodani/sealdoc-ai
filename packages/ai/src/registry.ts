import { AnthropicProvider } from './anthropic';
import { FakeProvider } from './fake';
import { OpenAIProvider } from './openai';
import type { ChatProvider, EmbeddingProvider, OcrProvider, ProviderName } from './types';

export interface AiConfig {
  /** Which provider embeds and reads scanned pages: one per deployment. */
  AI_PROVIDER: 'openai' | 'fake';
  OPENAI_API_KEY?: string | undefined;
  OPENAI_BASE_URL?: string | undefined;
  OPENAI_EMBEDDING_MODEL?: string | undefined;
  OPENAI_EMBEDDING_DIMENSIONS?: number | undefined;
  OPENAI_OCR_MODEL?: string | undefined;
  ANTHROPIC_API_KEY?: string | undefined;
}

/** The providers this deployment can use, built once from configuration. */
export class AiProviders {
  readonly embeddings: EmbeddingProvider;
  readonly ocr: OcrProvider;
  private readonly chats = new Map<ProviderName, ChatProvider>();
  private readonly offline: boolean;

  constructor(
    config: AiConfig,
    readonly fake: FakeProvider = new FakeProvider(),
  ) {
    this.offline = config.AI_PROVIDER === 'fake';
    if (config.AI_PROVIDER === 'openai' && config.OPENAI_API_KEY) {
      const openai = new OpenAIProvider({
        apiKey: config.OPENAI_API_KEY,
        ...(config.OPENAI_BASE_URL ? { baseUrl: config.OPENAI_BASE_URL } : {}),
        ...(config.OPENAI_EMBEDDING_MODEL ? { embeddingModel: config.OPENAI_EMBEDDING_MODEL } : {}),
        ...(config.OPENAI_EMBEDDING_DIMENSIONS
          ? { embeddingDimensions: config.OPENAI_EMBEDDING_DIMENSIONS }
          : {}),
        ...(config.OPENAI_OCR_MODEL ? { ocrModel: config.OPENAI_OCR_MODEL } : {}),
      });
      this.embeddings = openai;
      this.ocr = openai;
      this.chats.set('openai', openai);
    } else {
      this.embeddings = fake;
      this.ocr = fake;
    }
    if (config.ANTHROPIC_API_KEY) {
      this.chats.set('anthropic', new AnthropicProvider({ apiKey: config.ANTHROPIC_API_KEY }));
    }
    this.chats.set('fake', fake);
  }

  /** The chat provider for a model's vendor, or null when that vendor is not configured. */
  chat(provider: ProviderName): ChatProvider | null {
    // Offline mode answers every model with the fake provider, so the app works without keys.
    if (this.offline) return this.fake;
    return this.chats.get(provider) ?? null;
  }
}
