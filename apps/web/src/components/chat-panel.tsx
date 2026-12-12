'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useLibrary } from '@/lib/library';
import { useSession } from '@/lib/session';
import type { Conversation, DocumentView, Message, Model } from '@/lib/types';
import { Markdown } from './markdown';
import { RedlineCard } from './redline';
import { Alert, Button } from './ui';

/** For each question, the newest answer is shown; earlier variants can be flipped through. */
function visibleMessages(messages: Message[]): { msg: Message; variants: Message[] }[] {
  const replaced = new Set(
    messages.flatMap((m) => (m.regeneratedFromId ? [m.regeneratedFromId] : [])),
  );
  const rootOf = (m: Message): string => {
    let at = m;
    for (let i = 0; i < 20 && at.regeneratedFromId; i++) {
      const prev = messages.find((x) => x.id === at.regeneratedFromId);
      if (!prev) break;
      at = prev;
    }
    return at.id;
  };
  return messages
    .filter((m) => !replaced.has(m.id))
    .map((m) => ({
      msg: m,
      variants:
        m.role === 'assistant'
          ? messages.filter((x) => x.role === 'assistant' && rootOf(x) === rootOf(m))
          : [m],
    }));
}

function AssistantMessage({
  entry,
  conversationId,
  docs,
  models,
  onRegenerate,
  onChanged,
  busy,
}: {
  entry: { msg: Message; variants: Message[] };
  conversationId: string;
  docs: DocumentView[];
  models: Model[];
  onRegenerate: (messageId: string, model: string) => void;
  onChanged: () => void;
  busy: boolean;
}) {
  // The parent re-mounts this when a new variant arrives, so it starts on the newest.
  const [index, setIndex] = useState(entry.variants.length - 1);
  const m = entry.variants[index] ?? entry.msg;
  const [model, setModel] = useState(m.model ?? '');
  const target = m.proposal ? docs.find((d) => d.id === m.proposal?.targetDocumentId) : undefined;
  return (
    <div
      className="rounded-[var(--radius-card)] border border-line bg-card p-4"
      data-testid="assistant-message"
    >
      <div className="mb-1 flex items-center justify-between gap-2 text-[12px] text-muted">
        <span>
          <span className="font-semibold text-gold-ink">SealdocAI</span>
          {m.model ? ` · ${models.find((x) => x.id === m.model)?.displayName ?? m.model}` : ''}
          {m.creditsCharged
            ? ` · ${m.creditsCharged} credit${m.creditsCharged === 1 ? '' : 's'}`
            : ''}
        </span>
        {entry.variants.length > 1 && (
          <span className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Previous answer"
              disabled={index === 0}
              onClick={() => setIndex(index - 1)}
              className="px-1 disabled:opacity-40"
            >
              ‹
            </button>
            {index + 1} / {entry.variants.length}
            <button
              type="button"
              aria-label="Next answer"
              disabled={index === entry.variants.length - 1}
              onClick={() => setIndex(index + 1)}
              className="px-1 disabled:opacity-40"
            >
              ›
            </button>
          </span>
        )}
      </div>
      {m.status === 'failed' && !m.content ? (
        <p className="text-bad">This answer failed. Try regenerating it.</p>
      ) : (
        <Markdown text={m.content} citations={m.citations} />
      )}
      {m.proposal && (
        <RedlineCard
          proposal={m.proposal}
          conversationId={conversationId}
          messageId={m.id}
          documentTitle={target?.title ?? 'the document'}
          onDecided={onChanged}
        />
      )}
      {m.status !== 'streaming' && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2">
          <label className="sr-only" htmlFor={`regen-${m.id}`}>
            Model for regenerating
          </label>
          <select
            id={`regen-${m.id}`}
            value={model}
            onChange={(e) => setModel(e.target.value)}
            className="min-h-[32px] rounded-[var(--radius-btn)] border border-line bg-card px-2 text-[12.5px]"
          >
            {models.map((x) => (
              <option key={x.id} value={x.id}>
                {x.displayName}
              </option>
            ))}
          </select>
          <Button
            variant="ghost"
            className="min-h-[32px] px-2 text-[12.5px]"
            disabled={busy}
            onClick={() => onRegenerate(m.id, model)}
          >
            Regenerate
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * A chat: messages, a composer with @mentions of documents in scope, a model picker,
 * streamed answers with citation chips, regenerate, and edit proposals as redlines.
 */
export function ChatPanel({
  conversationId,
  compact = false,
}: {
  conversationId: string;
  compact?: boolean;
}) {
  const { reload } = useSession();
  const { refreshChats } = useLibrary();
  const [conv, setConv] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [docs, setDocs] = useState<DocumentView[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [model, setModel] = useState('');
  const [text, setText] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    const data = await api.get<{ conversation: Conversation; messages: Message[] }>(
      `/conversations/${conversationId}`,
    );
    setConv(data.conversation);
    setMessages(data.messages);
    const all = await api.get<{ documents: DocumentView[] }>('/documents?limit=100');
    setDocs(all.documents);
  }, [conversationId]);

  useEffect(() => {
    void Promise.resolve()
      .then(load)
      .catch((err: unknown) => setError(errorMessage(err)));
    void api.get<{ models: Model[] }>('/models').then((m) => {
      setModels(m.models);
      setModel(
        (current) => current || (m.models.find((x) => x.isDefault)?.id ?? m.models[0]?.id ?? ''),
      );
    });
    return () => abort.current?.abort();
  }, [load]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  const inScope = conv
    ? docs.filter((d) =>
        conv.scope.kind === 'documents' ? conv.scope.documentIds.includes(d.id) : true,
      )
    : [];

  const run = async (path: string, body: Record<string, unknown>, question?: Message) => {
    setStreaming(true);
    setError(null);
    abort.current = new AbortController();
    const draftId = `draft-${Date.now()}`;
    const draft: Message = {
      id: draftId,
      role: 'assistant',
      content: '',
      citations: [],
      mentionedDocumentIds: [],
      proposal: null,
      model: typeof body.model === 'string' ? body.model : model,
      regeneratedFromId: typeof body.regenerateOf === 'string' ? body.regenerateOf : null,
      variant: 1,
      creditsCharged: 0,
      status: 'streaming',
      createdAt: new Date().toISOString(),
    };
    setMessages((list) => [...list, ...(question ? [question] : []), draft]);
    const payload = { ...body };
    delete payload.regenerateOf;
    try {
      await api.stream(
        path,
        payload,
        (event, data) => {
          if (event === 'delta') {
            setMessages((list) =>
              list.map((m) =>
                m.id === draftId ? { ...m, content: m.content + String(data.text ?? '') } : m,
              ),
            );
          } else if (event === 'done' && data.message) {
            const final = data.message as Message;
            setMessages((list) => list.map((m) => (m.id === draftId ? final : m)));
          } else if (event === 'error') {
            setError('The model could not answer. Try again or pick another model.');
          }
        },
        abort.current.signal,
      );
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setError(errorMessage(err));
        setMessages((list) => list.filter((m) => m.id !== draftId && m.id !== question?.id));
        if (question && err instanceof ApiError) setText(question.content);
      }
    } finally {
      setStreaming(false);
      await Promise.all([
        load().catch(() => undefined),
        reload().catch(() => undefined),
        refreshChats().catch(() => undefined),
      ]);
    }
  };

  const ask = () => {
    const content = text.trim();
    if (!content || streaming) return;
    setText('');
    const question: Message = {
      id: `q-${Date.now()}`,
      role: 'user',
      content,
      citations: [],
      mentionedDocumentIds: mentions,
      proposal: null,
      model: null,
      regeneratedFromId: null,
      variant: 1,
      creditsCharged: 0,
      status: 'complete',
      createdAt: new Date().toISOString(),
    };
    const body = { content, model, mentionedDocumentIds: mentions };
    setMentions([]);
    void run(`/conversations/${conversationId}/messages`, body, question);
  };

  const regenerate = (messageId: string, chosen: string) => {
    void run(`/conversations/${conversationId}/messages/${messageId}/regenerate`, {
      model: chosen,
      regenerateOf: messageId,
    });
  };

  return (
    <div className={`flex flex-col gap-3 ${compact ? 'h-full' : ''}`}>
      {conv && conv.scope.kind === 'documents' && !compact && (
        <p className="text-[13px] text-muted">
          Asking about: {inScope.map((d) => d.title).join(', ') || 'documents not ready yet'}
        </p>
      )}
      <div
        className={`flex flex-col gap-3 ${compact ? 'min-h-0 flex-1 overflow-y-auto pr-1' : ''}`}
        aria-live="polite"
      >
        {messages.length === 0 && (
          <p className="text-[14px] text-muted">
            Ask a question about these documents. Answers cite the pages they come from.
          </p>
        )}
        {visibleMessages(messages).map((entry) =>
          entry.msg.role === 'user' ? (
            <div
              key={entry.msg.id}
              className="ml-auto max-w-[85%] rounded-[var(--radius-card)] bg-navy px-4 py-2.5 text-[14.5px] text-white whitespace-pre-wrap"
              data-testid="user-message"
            >
              {entry.msg.content}
            </div>
          ) : (
            <AssistantMessage
              key={`${entry.msg.id}-${entry.variants.length}`}
              entry={entry}
              conversationId={conversationId}
              docs={docs}
              models={models}
              busy={streaming}
              onRegenerate={regenerate}
              onChanged={() => void load()}
            />
          ),
        )}
        {streaming && (
          <p className="text-[13px] text-gold-ink" role="status">
            Thinking…
          </p>
        )}
        <div ref={bottom} />
      </div>
      {error && <Alert>{error}</Alert>}
      <form
        className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-line bg-card p-3"
        onSubmit={(e) => {
          e.preventDefault();
          ask();
        }}
      >
        <label htmlFor={`ask-${conversationId}`} className="sr-only">
          Your question
        </label>
        <textarea
          id={`ask-${conversationId}`}
          rows={compact ? 2 : 3}
          value={text}
          maxLength={8000}
          placeholder="Ask about your documents, or ask for an edit…"
          className="w-full resize-y rounded-[var(--radius-btn)] border border-line bg-card px-3 py-2 text-[15px]"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              ask();
            }
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor={`model-${conversationId}`}>
              Model
            </label>
            <select
              id={`model-${conversationId}`}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="min-h-[34px] rounded-[var(--radius-btn)] border border-line bg-card px-2 text-[13px]"
            >
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName}
                </option>
              ))}
            </select>
            {inScope.length > 1 && (
              <>
                <label className="sr-only" htmlFor={`mention-${conversationId}`}>
                  Mention a document
                </label>
                <select
                  id={`mention-${conversationId}`}
                  value=""
                  onChange={(e) => {
                    const id = e.target.value;
                    if (id)
                      setMentions((list) =>
                        list.includes(id) ? list.filter((x) => x !== id) : [...list, id],
                      );
                  }}
                  className="min-h-[34px] rounded-[var(--radius-btn)] border border-line bg-card px-2 text-[13px]"
                >
                  <option value="">@ Focus on a document</option>
                  {inScope.map((d) => (
                    <option key={d.id} value={d.id}>
                      {mentions.includes(d.id) ? '✓ ' : ''}
                      {d.title}
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>
          {streaming ? (
            <Button type="button" variant="secondary" onClick={() => abort.current?.abort()}>
              Stop
            </Button>
          ) : (
            <Button type="submit" disabled={!text.trim()}>
              Ask
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
