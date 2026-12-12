import { describe, expect, it } from 'vitest';
import {
  AiProviders,
  AnthropicProvider,
  FakeProvider,
  OpenAIProvider,
  ProviderError,
  type ChatEvent,
} from './index';

function sseResponse(blocks: string[]): Response {
  return new Response(blocks.join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

async function collect(events: AsyncIterable<ChatEvent>) {
  const out: ChatEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

describe('OpenAI adapter', () => {
  it('streams text, assembles tool calls and reports usage', async () => {
    let sent: { url: string; body: Record<string, unknown>; auth: string } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      sent = {
        url,
        body: JSON.parse(String(init.body)),
        auth: new Headers(init.headers).get('authorization') ?? '',
      };
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"propose_edit","arguments":"{\\"a\\""}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":":1}"}}]}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":4}}}\n\n',
        'data: [DONE]\n\n',
      ]);
    }) as unknown as typeof fetch;
    const p = new OpenAIProvider({ apiKey: 'sk-test', fetch: fetchImpl });
    const events = await collect(
      p.chat({
        model: 'gpt-6-luna',
        system: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [{ name: 'propose_edit', description: 'd', parameters: {} }],
      }),
    );
    expect(events).toEqual([
      { type: 'text', delta: 'Hel' },
      { type: 'text', delta: 'lo' },
      { type: 'usage', inputTokens: 10, outputTokens: 2, cachedTokens: 4 },
      { type: 'tool_call', id: 'c1', name: 'propose_edit', arguments: '{"a":1}' },
    ]);
    expect(sent).toMatchObject({
      url: 'https://api.openai.com/v1/chat/completions',
      auth: 'Bearer sk-test',
    });
    expect((sent as unknown as { body: { messages: unknown[] } }).body.messages[0]).toEqual({
      role: 'system',
      content: 'sys',
    });
    // GPT-6 refuses function tools while reasoning is on.
    expect((sent as unknown as { body: Record<string, unknown> }).body.reasoning_effort).toBe(
      'none',
    );
  });

  it('embeds in input order and marks rate limits retryable', async () => {
    const ok = (async () =>
      new Response(
        JSON.stringify({
          data: [
            { index: 1, embedding: [0, 1] },
            { index: 0, embedding: [1, 0] },
          ],
        }),
      )) as unknown as typeof fetch;
    const vectors = await new OpenAIProvider({ apiKey: 'k', fetch: ok }).embed(['a', 'b']);
    expect(vectors.map((v) => Array.from(v))).toEqual([
      [1, 0],
      [0, 1],
    ]);
    const limited = (async () =>
      new Response('slow down', { status: 429 })) as unknown as typeof fetch;
    await expect(
      new OpenAIProvider({ apiKey: 'k', fetch: limited }).embed(['a']),
    ).rejects.toMatchObject({
      retryable: true,
      status: 429,
    });
  });

  it('sends a page image for OCR and returns the text', async () => {
    let image = '';
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      image = JSON.parse(String(init.body)).messages[0].content[1].image_url.url;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: ' Invoice 42 ' } }],
          usage: { prompt_tokens: 900, completion_tokens: 5 },
        }),
      );
    }) as unknown as typeof fetch;
    const out = await new OpenAIProvider({ apiKey: 'k', fetch: fetchImpl }).ocr(Buffer.from('png'));
    expect(out).toEqual({ text: 'Invoice 42', inputTokens: 900, outputTokens: 5 });
    expect(image).toBe(`data:image/png;base64,${Buffer.from('png').toString('base64')}`);
  });
});

describe('Anthropic adapter', () => {
  it('streams text and tool input, and reports usage', async () => {
    const fetchImpl = (async () =>
      sseResponse([
        'event: message_start\ndata: {"message":{"usage":{"input_tokens":20,"cache_read_input_tokens":5}}}\n\n',
        'event: content_block_delta\ndata: {"index":0,"delta":{"type":"text_delta","text":"Hi"}}\n\n',
        'event: content_block_start\ndata: {"index":1,"content_block":{"type":"tool_use","id":"t1","name":"propose_edit"}}\n\n',
        'event: content_block_delta\ndata: {"index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"x\\":2}"}}\n\n',
        'event: message_delta\ndata: {"usage":{"output_tokens":7}}\n\n',
      ])) as unknown as typeof fetch;
    const events = await collect(
      new AnthropicProvider({ apiKey: 'k', fetch: fetchImpl }).chat({
        model: 'm',
        system: 's',
        messages: [],
      }),
    );
    expect(events).toEqual([
      { type: 'text', delta: 'Hi' },
      { type: 'tool_call', id: 't1', name: 'propose_edit', arguments: '{"x":2}' },
      { type: 'usage', inputTokens: 20, outputTokens: 7, cachedTokens: 5 },
    ]);
  });

  it('turns an HTTP error into a ProviderError', async () => {
    const fetchImpl = (async () => new Response('', { status: 401 })) as unknown as typeof fetch;
    await expect(
      collect(
        new AnthropicProvider({ apiKey: 'k', fetch: fetchImpl }).chat({
          model: 'm',
          system: 's',
          messages: [],
        }),
      ),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it("keeps the provider's error code but never its message", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          error: { code: 'model_not_found', message: 'Incorrect API key provided: sk-abc' },
        }),
        { status: 404 },
      )) as unknown as typeof fetch;
    const err = await collect(
      new OpenAIProvider({ apiKey: 'k', fetch: fetchImpl }).chat({
        model: 'm',
        system: 's',
        messages: [],
      }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).code).toBe('model_not_found');
    expect(String((err as Error).message)).not.toContain('sk-abc');
  });
});

describe('registry and fake provider', () => {
  it('uses the fake provider offline and real adapters when keys are set', () => {
    const offline = new AiProviders({ AI_PROVIDER: 'fake' });
    expect(offline.chat('openai')?.name).toBe('fake');
    expect(offline.embeddings.embeddingModel).toBe('fake-embedding');
    const live = new AiProviders({
      AI_PROVIDER: 'openai',
      OPENAI_API_KEY: 'k',
      ANTHROPIC_API_KEY: 'a',
    });
    expect(live.chat('openai')?.name).toBe('openai');
    expect(live.chat('anthropic')?.name).toBe('anthropic');
  });

  it('fake embeddings put texts with shared words close together', async () => {
    const [a, b, c] = await new FakeProvider().embed([
      'rent is due monthly',
      'when is the rent due',
      'solar panels',
    ]);
    const dot = (x: Float32Array, y: Float32Array) => x.reduce((s, v, i) => s + v * (y[i] ?? 0), 0);
    expect(dot(a as Float32Array, b as Float32Array)).toBeGreaterThan(
      dot(a as Float32Array, c as Float32Array),
    );
  });
});
