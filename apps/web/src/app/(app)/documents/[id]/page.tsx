'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { MAX_EDIT_BYTES } from '@sealdoc/shared';
import { ChatPanel } from '@/components/chat-panel';
import { ConfirmDialog } from '@/components/dialog';
import { DocumentEditor } from '@/components/document-editor';
import { Markdown } from '@/components/markdown';
import { Alert, Button, Card, Pill } from '@/components/ui';
import { api, API_URL, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { useLibrary } from '@/lib/library';
import { splitPages } from '@/lib/pages';
import type { Conversation, DocumentView, Version } from '@/lib/types';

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
  const [viewing, setViewing] = useState<number | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [panel, setPanel] = useState<'chat' | 'versions' | null>('chat');
  const [chatId, setChatId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [content]);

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
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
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

      <div className={`grid gap-5 ${panel ? 'min-[1100px]:grid-cols-[1fr_420px]' : ''}`}>
        <Card className="min-w-0 p-6">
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
            <div className="flex flex-col gap-6" data-testid="document-text">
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
          <Card className="flex h-[calc(100vh-180px)] min-h-[480px] flex-col p-4 min-[1100px]:sticky min-[1100px]:top-6">
            {chatId ? (
              <ChatPanel conversationId={chatId} compact />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
                <p className="text-muted">
                  Ask questions about this document or ask the AI to suggest edits.
                </p>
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
          <Card className="p-4">
            <h2 className="text-[18px]">Version history</h2>
            <ul className="mt-3 flex flex-col gap-2">
              {versions.map((v) => (
                <li
                  key={v.id}
                  className="flex items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-line px-3 py-2"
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
                        }[v.source]
                      }{' '}
                      · {new Date(v.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex gap-1">
                    <Button
                      variant="ghost"
                      className="min-h-[32px] px-2 text-[12.5px]"
                      onClick={() => void load(v.versionNo)}
                    >
                      View
                    </Button>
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
