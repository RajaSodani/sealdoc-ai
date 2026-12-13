'use client';

import { PURGE_AFTER_DAYS } from '@sealdoc/shared';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ConfirmDialog, TextDialog } from '@/components/dialog';
import { LibrarySearch } from '@/components/library-search';
import { UploadZone } from '@/components/upload-zone';
import { Alert, Button, Card, Pill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { folderPath, useLibrary } from '@/lib/library';
import { statusText } from '@/lib/status';
import type { DocumentView } from '@/lib/types';

function DocumentRow({ doc, onChange }: { doc: DocumentView; onChange: () => void }) {
  const { folders, labels } = useLibrary();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      setError(null);
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const tone = doc.status === 'ready' ? 'ok' : doc.status === 'failed' ? 'bad' : 'gold';
  return (
    <li
      className="flex flex-col gap-2 border-b border-line px-4 py-3 last:border-b-0"
      data-testid="document-row"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          {doc.status === 'ready' ? (
            <Link href={`/documents/${doc.id}`} className="font-semibold text-navy hover:underline">
              {doc.title}
            </Link>
          ) : (
            <span className="font-semibold">{doc.title}</span>
          )}
          <p className="text-[13px] text-muted">
            {doc.format.toUpperCase()} · {formatBytes(doc.sizeBytes)}
            {doc.pageCount ? ` · ${doc.pageCount} pages` : ''}
            {doc.folderId ? ` · ${folderPath(folders, doc.folderId)}` : ''}
          </p>
          <div className="mt-1 flex flex-wrap gap-1">
            {doc.labelIds.map((id) => {
              const l = labels.find((x) => x.id === id);
              return l ? (
                <span
                  key={id}
                  className="rounded-full px-2 py-0.5 text-[11.5px] font-semibold text-white"
                  style={{ background: l.color }}
                >
                  {l.name}
                </span>
              ) : null;
            })}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={tone}>
            <span data-testid="document-status">{statusText(doc)}</span>
          </Pill>
          {doc.status === 'failed' && (
            <Button
              variant="secondary"
              className="min-h-[34px] px-3 text-[13px]"
              busy={busy}
              onClick={() => void act(() => api.post(`/documents/${doc.id}/retry`))}
            >
              Retry
            </Button>
          )}
          <Button
            variant="ghost"
            className="min-h-[34px] px-2.5 text-[13px]"
            onClick={() => setDialog('rename')}
          >
            Rename
          </Button>
          <label className="sr-only" htmlFor={`move-${doc.id}`}>
            Move {doc.title}
          </label>
          <select
            id={`move-${doc.id}`}
            className="min-h-[34px] rounded-[var(--radius-btn)] border border-line bg-card px-2 text-[13px]"
            value={doc.folderId ?? ''}
            onChange={(e) =>
              void act(() =>
                api.patch(`/documents/${doc.id}`, { folderId: e.target.value || null }),
              )
            }
          >
            <option value="">No folder</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {folderPath(folders, f.id)}
              </option>
            ))}
          </select>
          {labels.length > 0 && (
            <>
              <label className="sr-only" htmlFor={`label-${doc.id}`}>
                Toggle a label on {doc.title}
              </label>
              <select
                id={`label-${doc.id}`}
                className="min-h-[34px] rounded-[var(--radius-btn)] border border-line bg-card px-2 text-[13px]"
                value=""
                onChange={(e) => {
                  const id = e.target.value;
                  const next = doc.labelIds.includes(id)
                    ? doc.labelIds.filter((x) => x !== id)
                    : [...doc.labelIds, id];
                  void act(() => api.patch(`/documents/${doc.id}`, { labelIds: next }));
                }}
              >
                <option value="">Labels…</option>
                {labels.map((l) => (
                  <option key={l.id} value={l.id}>
                    {doc.labelIds.includes(l.id) ? '✓ ' : ''}
                    {l.name}
                  </option>
                ))}
              </select>
            </>
          )}
          <Button
            variant="ghost"
            className="min-h-[34px] px-2.5 text-[13px] text-bad hover:text-bad"
            onClick={() => setDialog('delete')}
          >
            Delete
          </Button>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {dialog === 'rename' && (
        <TextDialog
          title="Rename document"
          label="Name"
          initial={doc.title}
          submitLabel="Save name"
          maxLength={200}
          onClose={() => setDialog(null)}
          onSubmit={async (title) => {
            await api.patch(`/documents/${doc.id}`, { title });
            onChange();
          }}
        />
      )}
      {dialog === 'delete' && (
        <ConfirmDialog
          title="Delete this document?"
          description={
            <>
              <strong className="text-ink">{doc.title}</strong> disappears from your library and
              chats now, and is erased for good, with its key, after {PURGE_AFTER_DAYS} days.
            </>
          }
          confirmLabel="Delete document"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api.delete(`/documents/${doc.id}`);
            onChange();
          }}
        />
      )}
    </li>
  );
}

export default function LibraryPage() {
  const { folders, folderFilter, labelFilter, labels } = useLibrary();
  const [docs, setDocs] = useState<DocumentView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  // Several reloads can overlap (two uploads finishing together); only the newest
  // request may update the list, or an older reply could bring back a stale status.
  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const q = folderFilter === undefined ? '' : `?folderId=${folderFilter ?? 'root'}`;
      const res = await api.get<{ documents: DocumentView[] }>(`/documents${q}`);
      if (request !== latest.current) return;
      setDocs(res.documents);
      setError(null);
    } catch (err) {
      if (request === latest.current) setError(errorMessage(err));
    }
  }, [folderFilter]);

  useEffect(() => {
    void Promise.resolve().then(() => load());
  }, [load]);

  // While anything is still being read or indexed (from this tab, another tab or a
  // retry), refresh every few seconds so rows turn Ready without a page reload.
  const pending = docs?.some((d) => d.status === 'queued' || d.status === 'processing') ?? false;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [pending, load]);

  const shown = docs?.filter((d) => !labelFilter || d.labelIds.includes(labelFilter)) ?? null;
  const heading =
    folderFilter === undefined
      ? 'Library'
      : folderFilter === null
        ? 'Library'
        : folderPath(folders, folderFilter);
  const label = labels.find((l) => l.id === labelFilter);

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="label-caps text-gold-ink">Private document vault</p>
          <h1 className="mt-1">{heading}</h1>
          {label && <p className="text-[14px] text-muted">Showing label: {label.name}</p>}
        </div>
        <Pill tone="ok">Encrypted</Pill>
      </header>

      <LibrarySearch onActive={setSearching} />

      {/* Hidden, not removed, while searching: uploads in progress keep going. */}
      <div className={searching ? 'hidden' : ''}>
        <UploadZone
          folderId={typeof folderFilter === 'string' ? folderFilter : null}
          onChange={() => void load()}
        />
      </div>

      {error && <Alert>{error}</Alert>}
      {!searching && shown && shown.length === 0 && (
        <Card className="p-8 text-center text-muted">
          No documents here yet. Drop a file above to add one.
        </Card>
      )}
      {!searching && shown && shown.length > 0 && (
        <Card>
          <ul aria-label="Documents">
            {shown.map((d) => (
              <DocumentRow key={d.id} doc={d} onChange={() => void load()} />
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
