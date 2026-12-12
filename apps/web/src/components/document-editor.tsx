'use client';

import { MAX_EDIT_BYTES } from '@sealdoc/shared';
import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { diffDocument } from '@/lib/diff';
import { formatBytes } from '@/lib/format';
import { splitPages } from '@/lib/pages';
import { ConfirmDialog, Modal } from './dialog';
import { Markdown } from './markdown';
import { Alert, Button } from './ui';

const encoder = new TextEncoder();

/**
 * Edits a document's text by hand. Nothing is saved until the user reviews the changes
 * as a redline and confirms; saving makes a new version (older ones stay in Versions).
 * The save names the version the edit started from, so it never overwrites a change
 * made meanwhile in another tab or by an accepted AI suggestion.
 */
export function DocumentEditor({
  documentId,
  baseVersionId,
  baseVersionNo,
  initialText,
  onSaved,
  onCancel,
}: {
  documentId: string;
  baseVersionId: string;
  baseVersionNo: number;
  initialText: string;
  onSaved: (versionNo: number) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const [dialog, setDialog] = useState<'review' | 'discard' | null>(null);
  const dirty = text !== initialText;
  const bytes = useMemo(() => encoder.encode(text).length, [text]);
  const tooLarge = bytes > MAX_EDIT_BYTES;
  const empty = text.trim() === '';

  // Warn before leaving the page with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const canSave = dirty && !tooLarge && !empty;
  const review = () => {
    if (canSave) setDialog('review');
  };

  return (
    <div className="flex flex-col gap-3" data-testid="document-editor">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Editor view"
          className="inline-flex rounded-[var(--radius-btn)] bg-sunk p-1"
        >
          {(['write', 'preview'] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(m)}
              className={`rounded-[calc(var(--radius-btn)-2px)] px-3 py-1.5 text-[13.5px] font-semibold ${mode === m ? 'bg-card text-navy shadow-[var(--shadow-soft)]' : 'text-muted hover:text-ink'}`}
            >
              {m === 'write' ? 'Write' : 'Preview'}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => (dirty ? setDialog('discard') : onCancel())}>
            Cancel
          </Button>
          <Button onClick={review} disabled={!canSave}>
            Review and save
          </Button>
        </div>
      </div>

      <p className="text-[13px] text-muted">
        Editing version {baseVersionNo}. Saving creates version {baseVersionNo + 1}; the original
        file and older versions are kept. Lines like{' '}
        <code className="rounded bg-sunk px-1">&lt;!-- page: 3 --&gt;</code> mark page breaks: keep
        them so citations point to the right page.
      </p>

      {mode === 'write' ? (
        <textarea
          aria-label="Document text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
              e.preventDefault();
              review();
            }
          }}
          spellCheck
          autoFocus
          className="min-h-[65vh] w-full resize-y rounded-[var(--radius-btn)] border border-line bg-card p-4 font-mono text-[14px] leading-relaxed text-ink"
        />
      ) : (
        <div className="min-h-[65vh] rounded-[var(--radius-btn)] border border-line p-5">
          {splitPages(text).map((p, i) => (
            <section key={i} className="mb-6">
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

      <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-muted">
        <span>{dirty ? 'Unsaved changes' : 'No changes yet'}</span>
        <span className={tooLarge ? 'font-semibold text-bad' : ''}>
          {formatBytes(bytes)} of {formatBytes(MAX_EDIT_BYTES)}
        </span>
      </div>
      {tooLarge && (
        <Alert>
          The text is over {formatBytes(MAX_EDIT_BYTES)}, the most that can be edited here. Remove
          some text to save.
        </Alert>
      )}
      {empty && <Alert>The document cannot be empty.</Alert>}

      {dialog === 'review' && (
        <ReviewDialog
          documentId={documentId}
          baseVersionId={baseVersionId}
          before={initialText}
          after={text}
          nextVersionNo={baseVersionNo + 1}
          onClose={() => setDialog(null)}
          onSaved={onSaved}
        />
      )}
      {dialog === 'discard' && (
        <ConfirmDialog
          title="Discard your changes?"
          description="Your edits to this document will be lost. The saved text does not change."
          confirmLabel="Discard changes"
          onClose={() => setDialog(null)}
          onConfirm={onCancel}
        />
      )}
    </div>
  );
}

function ReviewDialog({
  documentId,
  baseVersionId,
  before,
  after,
  nextVersionNo,
  onClose,
  onSaved,
}: {
  documentId: string;
  baseVersionId: string;
  before: string;
  after: string;
  nextVersionNo: number;
  onClose: () => void;
  onSaved: (versionNo: number) => void;
}) {
  const diff = useMemo(() => diffDocument(before, after), [before, after]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.raw('PUT', `/documents/${documentId}/content`, {
        body: after,
        headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'If-Match': baseVersionId },
      });
      const saved = (await res.json()) as { versionNo: number };
      onSaved(saved.versionNo);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Review your changes"
      description={
        <>
          <span className="font-semibold text-ok">+{diff.addedWords.toLocaleString('en-US')}</span>{' '}
          words added,{' '}
          <span className="font-semibold text-bad">
            −{diff.removedWords.toLocaleString('en-US')}
          </span>{' '}
          removed. Saving makes version {nextVersionNo}.
        </>
      }
      onClose={onClose}
      wide
    >
      <div
        className="max-h-[50vh] overflow-y-auto rounded-[var(--radius-btn)] border border-line bg-sunk/50 p-4 font-mono text-[13px] leading-relaxed whitespace-pre-wrap"
        data-testid="edit-review"
      >
        {diff.parts.map((part, i) =>
          part.kind === 'same' ? (
            <span key={i} className="text-muted">
              {part.text}
            </span>
          ) : part.kind === 'removed' ? (
            <del key={i} className="bg-bad/10 text-bad">
              {part.text}
            </del>
          ) : (
            <ins key={i} className="bg-ok/10 text-ok">
              {part.text}
            </ins>
          ),
        )}
      </div>
      <p className="text-[13px] text-muted">
        Search and chat use the new text once it is re-indexed, usually within a minute. Pending AI
        suggestions on the old text will be marked out of date.
      </p>
      {error && <Alert>{error}</Alert>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          Keep editing
        </Button>
        <Button data-autofocus busy={busy} onClick={() => void save()}>
          Save version {nextVersionNo}
        </Button>
      </div>
    </Modal>
  );
}
