import { createHash } from 'node:crypto';
import type { ChatEvent, ChatProvider, ChatRequest, EmbeddingProvider, OcrProvider } from './types';

const DIMENSIONS = 256;

const STOP = new Set(
  'the and for are was were has have had how much what who when where which why with from that this these those into onto its our your their there here not but can will would should could about than then them they you she him her his'.split(
    ' ',
  ),
);

/** Content words only, so the fake ranks passages roughly the way a real model would. */
function words(text: string): string[] {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).filter((w) => w.length > 2 && !STOP.has(w));
}

/**
 * An offline provider for tests and local development without an API key. Embeddings are
 * hashed bags of words, so texts sharing words are close; chat answers from the context
 * it is given and cites the first source; OCR returns a fixed line. Never for production.
 */
export class FakeProvider implements ChatProvider, EmbeddingProvider, OcrProvider {
  readonly name = 'fake' as const;
  readonly embeddingModel = 'fake-embedding';
  readonly dimensions = DIMENSIONS;

  /** The last answer request, so tests can check what the model was sent. */
  lastRequest: ChatRequest | null = null;
  /** Set by tests to script the next answer: text, optionally a tool call, or a failure. */
  script: { text?: string; tool?: { name: string; arguments: unknown }; fail?: Error } | null =
    null;

  embed(texts: string[]): Promise<Float32Array[]> {
    return Promise.resolve(
      texts.map((text) => {
        const v = new Float32Array(DIMENSIONS);
        for (const w of words(text)) {
          const h = createHash('sha256').update(w).digest();
          const i = h.readUInt16BE(0) % DIMENSIONS;
          v[i] = (v[i] ?? 0) + 1;
        }
        const norm = Math.hypot(...v) || 1;
        return v.map((x) => x / norm);
      }),
    );
  }

  async *chat(request: ChatRequest): AsyncIterable<ChatEvent> {
    // Titles never use the test script, which belongs to the answer running alongside.
    if (request.purpose === 'title') {
      // Offline titles: the question's first few content words, capitalised.
      const picked = words(request.messages.at(-1)?.content ?? '').slice(0, 5);
      const title = picked.join(' ').replace(/^./, (c) => c.toUpperCase()) || 'New chat';
      yield { type: 'text', delta: title };
      yield { type: 'usage', inputTokens: 40, outputTokens: 6, cachedTokens: 0 };
      return;
    }
    this.lastRequest = request;
    const scripted = this.script;
    this.script = null;
    if (scripted?.fail) throw scripted.fail;
    const first = /\[(S\d+)\]/.exec(request.system)?.[1];
    const text =
      scripted?.text ??
      (first
        ? `Based on the documents, here is the answer [${first}].`
        : 'I could not find that in the documents.');
    for (const piece of text.match(/.{1,12}/gs) ?? []) {
      await Promise.resolve();
      yield { type: 'text', delta: piece };
    }
    // Offline demo of edit proposals: `change "old" to "new"` proposes that edit to D1.
    const last = request.messages.at(-1)?.content ?? '';
    const edit = /change "([^"]+)" to "([^"]*)"/i.exec(last);
    if (
      !scripted &&
      edit?.[1] &&
      request.system.includes(edit[1]) &&
      request.tools?.some((t) => t.name === 'propose_edit')
    ) {
      yield {
        type: 'tool_call',
        id: 'call_edit',
        name: 'propose_edit',
        arguments: JSON.stringify({
          document: 'D1',
          summary: 'Requested change',
          changes: [{ before: edit[1], after: edit[2] ?? '' }],
        }),
      };
    }
    if (scripted?.tool) {
      yield {
        type: 'tool_call',
        id: 'call_1',
        name: scripted.tool.name,
        arguments: JSON.stringify(scripted.tool.arguments),
      };
    }
    const inputTokens = Math.ceil(
      (request.system.length + request.messages.reduce((n, m) => n + m.content.length, 0)) / 4,
    );
    yield { type: 'usage', inputTokens, outputTokens: Math.ceil(text.length / 4), cachedTokens: 0 };
  }

  ocr(): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
    return Promise.resolve({
      text: 'Text read from a scanned page.',
      inputTokens: 800,
      outputTokens: 10,
    });
  }
}
