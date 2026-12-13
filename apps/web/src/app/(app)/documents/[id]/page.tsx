'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_EDIT_BYTES } from '@sealdoc/shared';
import { ChatPanel, QuoteCard } from '@/components/chat-panel';
import { ConfirmDialog } from '@/components/dialog';
import { DocumentEditor } from '@/components/document-editor';
import { Markdown } from '@/components/markdown';
import { NewVersionButton } from '@/components/new-version';
import { CompareVersionsDialog } from '@/components/version-compare';
import { Alert, Button, Card, Pill } from '@/components/ui';
import { api, API_URL, errorMessage } from '@/lib/api';
import { blocksToHighlight } from '@/lib/cite-match';
import { clearCitation, useCitationTarget, type CitationTarget } from '@/lib/citation-target';
import { scrollToCenter } from '@/lib/scroll';
import { clearQuote, setQuote, useQuote } from '@/lib/selection';
import { formatBytes } from '@/lib/format';
import { useLibrary } from '@/lib/library';
import { splitPages } from '@/lib/pages';
import type { Conversation, DocumentView, Version } from '@/lib/types';

/** How long a cited passage stays highlighted; matches the fade in globals.css. */
const CITE_FLASH_MS = 3200;

/** The document's text page by page, with a chat beside it and its version history. */
export default function DocumentPage() {
  const { id } = useParams<{ id: string }>();
  const { refreshChats } = useLibrary();
  const [doc, setDoc] = useState<DocumentView | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [versionNo, setVersionNo] = useState<number | null>(null);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<Version | null>(null);
  const [comparing, setComparing] = useState<{ from: number; to: number } | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [panel, setPanel] = useState<'chat' | 'versions' | null>('chat');
  const [chatId, setChatId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const textRef = useRef<HTMLDivElement>(null);
  // A citation opened with "Show in document" is taken from the in-memory hand-off into
  // this page's state, so it is forgotten when the page is left.
  const pending = useCitationTarget(id);
  const [citation, setCitation] = useState<CitationTarget | null>(null);
  if (pending && pending !== citation) setCitation(pending);
  useEffect(() => {
    if (pending) clearCitation();
  }, [pending]);

  const load = useCallback(
    async (no: number | null = null) => {
      try {
        const d = await api.get<{ document: DocumentView }>(`/documents/${id}`);
        setDoc(d.document);
        const res = await api.raw(
          'GET',
          no ? `/documents/${id}/versions/${no}/content` : `/documents/${id}/content`,
        );
        setContent(await res.text());
        const current = Number(res.headers.get('X-Version-No'));
        if (!no) {
          setVersionNo(current);
          setVersionId(res.headers.get('X-Version-Id'));
        }
        setViewing(no ?? current);
        setVersions((await api.get<{ versions: Version[] }>(`/documents/${id}/versions`)).versions);
        setError(null);
      } catch (err) {
        setError(errorMessage(err));
      }
    },
    [id],
  );

  useEffect(() => {
    void Promise.resolve().then(() => load());
  }, [load]);

  // Reuse this document's side-panel chat, or start one.
  useEffect(() => {
    void (async () => {
      const list = await api.get<{ conversations: Conversation[] }>(
        `/conversations?documentId=${id}`,
      );
      const existing = list.conversations.find(
        (c) => c.origin === 'document_panel' && c.scope.documentIds.length === 1,
      );
      if (existing) setChatId(existing.id);
    })().catch(() => undefined);
  }, [id]);

  // Jump to #page-N once the text is on screen (citation chips link here).
  useEffect(() => {
    if (!content || !window.location.hash) return;
    const el = document.getElementById(window.location.hash.slice(1));
    if (el) scrollToCenter(el);
  }, [content]);

  // A citation was opened: flash the lines it points to and scroll the document pane
  // there, then let the highlight fade. Matching runs on the text on screen; the passage
  // never leaves memory.
  const reloadedFor = useRef<CitationTarget | null>(null);
  useEffect(() => {
    const root = textRef.current;
    if (!citation || !root || editing) return;
    if (viewing !== null && versionNo !== null && viewing !== versionNo) {
      // Citations point at the current text: leave the older version being viewed.
      if (reloadedFor.current !== citation) {
        reloadedFor.current = citation;
        void Promise.resolve().then(() => load());
      }
      return;
    }
    for (const el of root.querySelectorAll('[data-cited]')) el.removeAttribute('data-cited');
    const blocks = Array.from(
      root.querySelectorAll<HTMLElement>('p, li, tr, h1, h2, h3, h4, h5, h6, blockquote, pre'),
    ).filter((el) => !el.querySelector('p, li, tr, pre'));
    const texts = blocks.map((el) =>
      el.tagName === 'TR'
        ? Array.from(el.children, (c) => c.textContent ?? '').join(' ')
        : (el.textContent ?? ''),
    );
    const picked = blocksToHighlight(texts, citation.passage, citation.claim);
    void root.offsetWidth; // restart the fade when the same lines are cited again
    for (const i of picked) blocks[i]?.setAttribute('data-cited', '');
    const first =
      blocks[picked[0] ?? -1] ??
      (citation.page ? document.getElementById(`page-${citation.page}`) : null);
    if (first) scrollToCenter(first);
    const done = setTimeout(() => {
      for (const el of root.querySelectorAll('[data-cited]')) el.removeAttribute('data-cited');
      setCitation(null);
    }, CITE_FLASH_MS);
    return () => clearTimeout(done);
  }, [citation, content, editing, viewing, versionNo, load]);

  // Selecting text in the document attaches it to the chat box as the passage the next
  // question is about. The selection stays marked (CSS highlight) while attached, even
  // after the click into the chat box clears the browser's own selection.
  const quote = useQuote([id]);
  const quoteRange = useRef<Range | null>(null);
  const takeSelection = () => {
    const root = textRef.current;
    const sel = window.getSelection();
    if (!root || !sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return;
    quoteRange.current = range.cloneRange();
    setQuote({ documentId: id, text: sel.toString() });
  };
  useEffect(() => {
    if (typeof CSS === 'undefined' || !('highlights' in CSS)) return;
    if (quote && quoteRange.current) {
      CSS.highlights.set('sealdoc-quote', new Highlight(quoteRange.current));
    } else {
      CSS.highlights.delete('sealdoc-quote');
      quoteRange.current = null;
    }
  }, [quote]);
  // Leaving the document drops its selection.
  useEffect(() => clearQuote, [id]);

  const startChat = async () => {
    const res = await api.post<{ conversation: Conversation }>('/conversations', {
      documentIds: [id],
      origin: 'document_panel',
    });
    setChatId(res.conversation.id);
    await refreshChats();
  };

  const pages = content ? splitPages(content) : [];
  const oldVersion = viewing !== null && versionNo !== null && viewing !== versionNo;
  const currentSize = versions.find((v) => v.current)?.sizeBytes ?? 0;
  const canEdit = doc?.status === 'ready' && !oldVersion && content !== null && versionId !== null;
  const editTooLarge = currentSize > MAX_EDIT_BYTES;

  return (
    // On wide screens the page fits the window: the document, the chat and the version
    // list each scroll on their own, and the page itself does not.
    <div className="flex flex-col gap-5 min-[1100px]:h-[calc(100vh-80px)]">
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <Link href="/" className="label-caps text-gold-ink hover:underline">
            ← Library
          </Link>
          <h1 className="mt-1 truncate text-[26px]" data-testid="document-title">
            {doc?.title ?? 'Document'}
          </h1>
          {doc && (
            <p className="text-[13px] text-muted">
              {doc.format.toUpperCase()} · {formatBytes(doc.sizeBytes)}
              {doc.pageCount ? ` · ${doc.pageCount} pages` : ''}
              {versionNo ? ` · version ${versionNo}` : ''}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {!editing && (
            <Button
              variant="secondary"
              disabled={!canEdit || editTooLarge}
              title={
                editTooLarge
                  ? `Documents over ${formatBytes(MAX_EDIT_BYTES)} of text cannot be edited in the browser.`
                  : undefined
              }
              onClick={() => {
                setNotice(null);
                setPanel(null);
                setEditing(true);
              }}
            >
              Edit
            </Button>
          )}
          {!editing && (
            <NewVersionButton
              documentId={id}
              currentVersionId={versionId}
              disabled={doc?.status !== 'ready'}
              onDone={() => {
                setError(null);
                setNotice(
                  'The new file is now the current version. Answers use only its text; earlier versions stay in Versions.',
                );
                void load();
              }}
              onError={(message) => {
                setNotice(null);
                setError(message);
              }}
            />
          )}
          <Button
            variant={panel === 'chat' ? 'primary' : 'secondary'}
            onClick={() => setPanel(panel === 'chat' ? null : 'chat')}
          >
            Ask AI
          </Button>
          <Button
            variant={panel === 'versions' ? 'primary' : 'secondary'}
            onClick={() => setPanel(panel === 'versions' ? null : 'versions')}
          >
            Versions
          </Button>
          <a
            href={`${API_URL}/documents/${id}/download`}
            className="inline-flex min-h-[42px] items-center rounded-[var(--radius-btn)] border border-line bg-card px-4 text-[14.5px] font-semibold hover:bg-sunk"
          >
            Download original
          </a>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert tone="ok">{notice}</Alert>}

      <div
        className={`grid gap-5 min-[1100px]:min-h-0 min-[1100px]:flex-1 min-[1100px]:grid-rows-[minmax(0,1fr)] ${panel ? 'min-[1100px]:grid-cols-[1fr_420px]' : ''}`}
      >
        <Card className="min-w-0 p-6 min-[1100px]:overflow-y-auto min-[1100px]:overscroll-contain">
          {oldVersion && (
            <div className="mb-4 flex items-center justify-between gap-2 rounded-[var(--radius-btn)] bg-gold/10 px-3 py-2 text-[14px]">
              <span>You are viewing version {viewing}, not the current one.</span>
              <Button
                variant="ghost"
                className="min-h-[32px] text-[13px]"
                onClick={() => void load()}
              >
                Back to current
              </Button>
            </div>
          )}
          {editing && content !== null && versionId && versionNo ? (
            <DocumentEditor
              documentId={id}
              baseVersionId={versionId}
              baseVersionNo={versionNo}
              initialText={content}
              onCancel={() => setEditing(false)}
              onSaved={(no) => {
                setEditing(false);
                setNotice(
                  `Saved as version ${no}. Search and chat use the new text once it is re-indexed, usually within a minute.`,
                );
                void load();
              }}
            />
          ) : content === null ? (
            <p className="text-muted">Opening…</p>
          ) : (
            <div
              ref={textRef}
              className="flex flex-col gap-6"
              data-testid="document-text"
              onPointerUp={takeSelection}
              onKeyUp={(e) => {
                if (e.shiftKey) takeSelection();
              }}
            >
              {pages.map((p, i) => (
                <section key={i} id={p.page ? `page-${p.page}` : undefined} className="scroll-mt-6">
                  {p.page !== null && (
                    <p className="label-caps mb-2 border-b border-line pb-1 text-muted">
                      Page {p.page}
                    </p>
                  )}
                  <Markdown text={p.markdown} />
                </section>
              ))}
            </div>
          )}
        </Card>

        {panel === 'chat' && (
          <Card className="flex h-[75vh] min-h-[480px] flex-col p-4 min-[1100px]:h-auto min-[1100px]:min-h-0">
            {chatId ? (
              <ChatPanel
                conversationId={chatId}
                compact
                onDocumentChanged={() => {
                  // An accepted AI edit is a new version: show its text and history.
                  void load();
                }}
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
                <p className="text-muted">
                  Ask questions about this document or ask the AI to suggest edits. Select text to
                  ask about that part.
                </p>
                {quote && (
                  <div className="w-full text-left">
                    <QuoteCard quote={quote} onRemove={clearQuote} />
                  </div>
                )}
                <Button
                  onClick={() =>
                    void startChat().catch((err: unknown) => setError(errorMessage(err)))
                  }
                >
                  Start a chat
                </Button>
              </div>
            )}
          </Card>
        )}

        {panel === 'versions' && (
          <Card className="p-4 min-[1100px]:overflow-y-auto">
            <h2 className="text-[18px]">Version history</h2>
            <ul className="mt-3 flex flex-col gap-2">
              {versions.map((v) => (
                <li
                  key={v.id}
                  className="flex flex-col gap-1.5 rounded-[var(--radius-btn)] border border-line px-3 py-2"
                  data-testid="version-row"
                >
                  <div>
                    <p className="font-semibold">
                      Version {v.versionNo} {v.current && <Pill tone="ok">Current</Pill>}
                    </p>
                    <p className="text-[12.5px] text-muted">
                      {
                        {
                          extraction: 'From the upload',
                          proposal: 'Accepted AI edit',
                          manual: 'Restored',
                          edit: 'Edited by you',
                          upload: 'New file uploaded',
                        }[v.source]
                      }{' '}
                      · {new Date(v.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-end gap-1">
                    <Button
                      variant="ghost"
                      className="min-h-[32px] px-2 text-[12.5px]"
                      onClick={() => void load(v.versionNo)}
                    >
                      View
                    </Button>
                    {versions.length > 1 && (
                      <Button
                        variant="ghost"
                        className="min-h-[32px] px-2 text-[12.5px]"
                        aria-label={`Compare version ${v.versionNo}`}
                        onClick={() => {
                          // An older version against the current one; the current one
                          // against the version before it.
                          const current = versions.find((x) => x.current)?.versionNo ?? v.versionNo;
                          const previous = Math.max(
                            ...versions
                              .filter((x) => x.versionNo < v.versionNo)
                              .map((x) => x.versionNo),
                            0,
                          );
                          setComparing(
                            v.current
                              ? { from: previous || v.versionNo, to: v.versionNo }
                              : { from: v.versionNo, to: current },
                          );
                        }}
                      >
                        Compare
                      </Button>
                    )}
                    {!v.current && (
                      <Button
                        variant="secondary"
                        className="min-h-[32px] px-2 text-[12.5px]"
                        disabled={editing}
                        onClick={() => setRestoring(v)}
                      >
                        Restore
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}
        {comparing && (
          <CompareVersionsDialog
            documentId={id}
            versions={versions}
            initial={comparing}
            onClose={() => setComparing(null)}
          />
        )}
        {restoring && (
          <ConfirmDialog
            title={`Restore version ${restoring.versionNo}?`}
            description={`Its text becomes the current text, saved as a new version. Version ${versionNo ?? ''} stays in the history, so you can switch back.`}
            confirmLabel="Restore"
            danger={false}
            onClose={() => setRestoring(null)}
            onConfirm={async () => {
              const res = await api.post<{ versionNo: number }>(
                `/documents/${id}/versions/${restoring.versionNo}/restore`,
              );
              setNotice(`Version ${restoring.versionNo} restored as version ${res.versionNo}.`);
              await load();
            }}
          />
        )}
      </div>
    </div>
  );
}
