'use client';

import { CHAT_SCOPE_MAX_DOCUMENTS } from '@sealdoc/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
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
        mode === 'documents' ? { documentIds: picked } : { folderId, includeSubfolders: true };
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

        {mode === 'documents' ? (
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
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {folderPath(folders, f.id)}
                </option>
              ))}
            </select>
          </div>
        )}
        {error && <Alert>{error}</Alert>}
        <div>
          <Button
            busy={busy}
            disabled={mode === 'documents' ? picked.length === 0 : !folderId}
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
                className="flex items-center justify-between gap-3 border-b border-line px-5 py-3 last:border-b-0"
              >
                <Link href={`/chat/${c.id}`} className="font-semibold text-navy hover:underline">
                  {c.title ?? 'New chat'}
                </Link>
                <span className="text-[13px] text-muted">
                  {c.scope.kind === 'folder'
                    ? 'Folder'
                    : `${c.scope.documentIds.length} document${c.scope.documentIds.length === 1 ? '' : 's'}`}{' '}
                  · {c.messageCount} messages
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
