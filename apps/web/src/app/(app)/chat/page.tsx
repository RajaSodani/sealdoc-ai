'use client';

import { CHAT_SCOPE_MAX_DOCUMENTS } from '@sealdoc/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from '@/components/dialog';
import { Alert, Button, Card } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { folderPath, useLibrary } from '@/lib/library';
import type { Conversation, DocumentView } from '@/lib/types';

/** Start a chat: pick documents (up to 25) or a folder, then ask. */
export default function ChatPage() {
  const router = useRouter();
  const { folders, conversations, refreshChats } = useLibrary();
  const [docs, setDocs] = useState<DocumentView[]>([]);
  const [mode, setMode] = useState<'documents' | 'folder'>('documents');
  const [picked, setPicked] = useState<string[]>([]);
  const [folderId, setFolderId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<Conversation | null>(null);

  // Ready documents per folder, counting subfolders (what a folder chat would cover).
  const readyInFolder = useMemo(() => {
    const children = new Map<string | null, string[]>();
    for (const f of folders) children.set(f.parentId, [...(children.get(f.parentId) ?? []), f.id]);
    const direct = new Map<string, number>();
    for (const d of docs) if (d.folderId) direct.set(d.folderId, (direct.get(d.folderId) ?? 0) + 1);
    const total = (id: string, seen = new Set<string>()): number => {
      if (seen.has(id)) return 0;
      seen.add(id);
      return (
        (direct.get(id) ?? 0) + (children.get(id) ?? []).reduce((n, c) => n + total(c, seen), 0)
      );
    };
    return new Map(folders.map((f) => [f.id, total(f.id)]));
  }, [folders, docs]);
  const hasFolders = folders.length > 0;
  // With no folders there is nothing to pick, so the chat is about documents.
  const scopeMode = hasFolders ? mode : 'documents';
  const folderReady = folderId ? (readyInFolder.get(folderId) ?? 0) : 0;

  useEffect(() => {
    void api
      .get<{ documents: DocumentView[] }>('/documents?limit=100')
      .then((d) => setDocs(d.documents.filter((x) => x.status === 'ready')))
      .catch((err: unknown) => setError(errorMessage(err)));
  }, []);

  const start = async () => {
    setBusy(true);
    try {
      const body =
        scopeMode === 'documents' ? { documentIds: picked } : { folderId, includeSubfolders: true };
      const res = await api.post<{ conversation: Conversation }>('/conversations', body);
      await refreshChats();
      router.push(`/chat/${res.conversation.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className="label-caps text-gold-ink">AI assistant</p>
        <h1 className="mt-1">Chat</h1>
      </div>

      <Card className="flex flex-col gap-4 p-5">
        <h2 className="text-[18px]">New chat</h2>
        {hasFolders && (
          <div role="radiogroup" aria-label="What to ask about" className="flex gap-2">
            {(['documents', 'folder'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                onClick={() => setMode(m)}
                className={`rounded-[var(--radius-btn)] border px-3 py-1.5 text-[14px] font-semibold ${mode === m ? 'border-navy bg-navy text-white' : 'border-line bg-card text-ink'}`}
              >
                {m === 'documents' ? 'Pick documents' : 'A whole folder'}
              </button>
            ))}
          </div>
        )}

        {scopeMode === 'documents' ? (
          docs.length === 0 ? (
            <p className="text-muted">
              No documents are ready yet. Upload one in the library first.
            </p>
          ) : (
            <fieldset className="flex max-h-72 flex-col gap-1 overflow-y-auto">
              <legend className="mb-1 text-[13.5px] text-muted">
                {picked.length} of up to {CHAT_SCOPE_MAX_DOCUMENTS} chosen
              </legend>
              {docs.map((d) => (
                <label
                  key={d.id}
                  className="flex items-center gap-2 rounded px-1 py-1 text-[14.5px] hover:bg-sunk"
                >
                  <input
                    type="checkbox"
                    checked={picked.includes(d.id)}
                    disabled={!picked.includes(d.id) && picked.length >= CHAT_SCOPE_MAX_DOCUMENTS}
                    onChange={(e) =>
                      setPicked((p) =>
                        e.target.checked ? [...p, d.id] : p.filter((x) => x !== d.id),
                      )
                    }
                  />
                  {d.title}
                </label>
              ))}
            </fieldset>
          )
        ) : (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="scope-folder" className="text-[13.5px] font-semibold">
              Folder (with its subfolders)
            </label>
            <select
              id="scope-folder"
              value={folderId}
              onChange={(e) => setFolderId(e.target.value)}
              className="min-h-[42px] rounded-[var(--radius-btn)] border border-line bg-card px-2"
            >
              <option value="">Choose a folder</option>
              {folders.map((f) => {
                const n = readyInFolder.get(f.id) ?? 0;
                return (
                  <option key={f.id} value={f.id}>
                    {folderPath(folders, f.id)} ({n === 0 ? 'empty' : `${n} ready`})
                  </option>
                );
              })}
            </select>
            {folderId && folderReady === 0 && (
              <p className="text-[13.5px] text-muted" data-testid="folder-empty">
                This folder has no ready documents yet. Upload or move documents into it first.
              </p>
            )}
            {folderReady > CHAT_SCOPE_MAX_DOCUMENTS && (
              <p className="text-[13.5px] text-bad">
                This folder has {folderReady} documents; a chat can cover at most{' '}
                {CHAT_SCOPE_MAX_DOCUMENTS}. Pick a smaller folder or choose documents instead.
              </p>
            )}
          </div>
        )}
        {error && <Alert>{error}</Alert>}
        <div>
          <Button
            busy={busy}
            disabled={
              scopeMode === 'documents'
                ? picked.length === 0
                : folderReady === 0 || folderReady > CHAT_SCOPE_MAX_DOCUMENTS
            }
            onClick={() => void start()}
          >
            Start chat
          </Button>
        </div>
      </Card>

      {conversations.length > 0 && (
        <Card>
          <h2 className="border-b border-line px-5 py-3 text-[18px]">Recent chats</h2>
          <ul>
            {conversations.map((c) => (
              <li
                key={c.id}
                data-testid="chat-row"
                className="flex items-center justify-between gap-3 border-b border-line px-5 py-3 last:border-b-0"
              >
                <Link href={`/chat/${c.id}`} className="font-semibold text-navy hover:underline">
                  {c.title ?? 'New chat'}
                </Link>
                <span className="flex items-center gap-3">
                  <span className="text-[13px] text-muted">
                    {c.scope.kind === 'folder'
                      ? 'Folder'
                      : `${c.scope.documentIds.length} document${c.scope.documentIds.length === 1 ? '' : 's'}`}{' '}
                    · {c.messageCount} messages
                  </span>
                  <Button
                    variant="ghost"
                    className="min-h-[32px] px-2 text-[12.5px] text-bad hover:text-bad"
                    aria-label={`Delete chat ${c.title ?? 'New chat'}`}
                    onClick={() => setDeleting(c)}
                  >
                    Delete
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {deleting && (
        <ConfirmDialog
          title="Delete this chat?"
          description={
            <>
              <strong className="text-ink">{deleting.title ?? 'New chat'}</strong> and all its
              messages and suggested edits are removed. Your documents are not changed.
            </>
          }
          confirmLabel="Delete chat"
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await api.delete(`/conversations/${deleting.id}`);
            await refreshChats();
          }}
        />
      )}
    </div>
  );
}
