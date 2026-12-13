'use client';

import { MAX_EDIT_BYTES } from '@sealdoc/shared';
import { useEffect, useId, useMemo, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { diffDocument, type DocumentDiff } from '@/lib/diff';
import { formatBytes } from '@/lib/format';
import type { Version } from '@/lib/types';
import { Modal } from './dialog';
import { Alert, Button } from './ui';

/** A whole-document redline: removed text struck through, added text underlined. */
export function DiffView({ diff, testId }: { diff: DocumentDiff; testId?: string }) {
  return (
    <div
      className="max-h-[50vh] overflow-y-auto rounded-[var(--radius-btn)] border border-line bg-sunk/50 p-4 font-mono text-[13px] leading-relaxed whitespace-pre-wrap"
      data-testid={testId}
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
  );
}

/** Counts of words added and removed, coloured like the redline. */
export function DiffSummary({ diff }: { diff: DocumentDiff }) {
  return (
    <>
      <span className="font-semibold text-ok">+{diff.addedWords.toLocaleString('en-US')}</span>{' '}
      words added,{' '}
      <span className="font-semibold text-bad">−{diff.removedWords.toLocaleString('en-US')}</span>{' '}
      removed
    </>
  );
}

const SOURCE: Record<Version['source'], string> = {
  extraction: 'from the upload',
  proposal: 'AI edit',
  manual: 'restored',
  edit: 'your edit',
  upload: 'new file',
};

/**
 * Compares any two versions of a document word by word. Texts are fetched once each and
 * compared in the browser; versions over the edit size limit are too large to compare.
 */
export function CompareVersionsDialog({
  documentId,
  versions,
  initial,
  onClose,
}: {
  documentId: string;
  versions: Version[];
  initial: { from: number; to: number };
  onClose: () => void;
}) {
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [texts, setTexts] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const ids = { from: useId(), to: useId() };
  const sorted = useMemo(() => [...versions].sort((a, b) => a.versionNo - b.versionNo), [versions]);
  const tooLarge = [from, to].some(
    (no) => (versions.find((v) => v.versionNo === no)?.sizeBytes ?? 0) > MAX_EDIT_BYTES,
  );

  useEffect(() => {
    if (tooLarge) return;
    let live = true;
    for (const no of [from, to]) {
      if (texts[no] !== undefined) continue;
      api
        .raw('GET', `/documents/${documentId}/versions/${no}/content`)
        .then((res) => res.text())
        .then(
          (text) => live && setTexts((t) => ({ ...t, [no]: text })),
          (err: unknown) => live && setError(errorMessage(err)),
        );
    }
    return () => {
      live = false;
    };
  }, [documentId, from, to, texts, tooLarge]);

  const before = texts[from];
  const after = texts[to];
  const diff = useMemo(
    () => (before !== undefined && after !== undefined ? diffDocument(before, after) : null),
    [before, after],
  );

  const picker = (id: string, label: string, value: number, set: (n: number) => void) => (
    <label htmlFor={id} className="flex flex-col gap-1 text-[13px] font-semibold">
      {label}
      <select
        id={id}
        value={value}
        onChange={(e) => set(Number(e.target.value))}
        className="min-h-[38px] rounded-[var(--radius-btn)] border border-line bg-card px-2 text-[14px] font-normal"
      >
        {sorted.map((v) => (
          <option key={v.versionNo} value={v.versionNo}>
            Version {v.versionNo} ({v.current ? 'current' : SOURCE[v.source]})
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <Modal
      title="Compare versions"
      description={
        diff && from !== to ? (
          <>
            From version {from} to version {to}: <DiffSummary diff={diff} />.
          </>
        ) : (
          'Pick two versions to see what changed between them.'
        )
      }
      onClose={onClose}
      wide
    >
      <div className="grid gap-3 min-[520px]:grid-cols-[1fr_auto_1fr] min-[520px]:items-end">
        {picker(ids.from, 'From', from, setFrom)}
        <Button
          variant="ghost"
          className="min-h-[38px] px-3"
          aria-label="Swap the two versions"
          onClick={() => {
            setFrom(to);
            setTo(from);
          }}
        >
          ⇄
        </Button>
        {picker(ids.to, 'To', to, setTo)}
      </div>
      {error && <Alert>{error}</Alert>}
      {tooLarge ? (
        <Alert tone="info">
          Versions over {formatBytes(MAX_EDIT_BYTES)} of text are too large to compare here.
        </Alert>
      ) : from === to ? (
        <p className="text-[14px] text-muted">These are the same version.</p>
      ) : !diff ? (
        <p className="text-[14px] text-muted">Opening both versions…</p>
      ) : diff.addedWords === 0 && diff.removedWords === 0 ? (
        <p className="text-[14px] text-muted" data-testid="version-diff">
          No differences in the text.
        </p>
      ) : (
        <DiffView diff={diff} testId="version-diff" />
      )}
      <div className="flex justify-end">
        <Button variant="secondary" data-autofocus onClick={onClose}>
          Close
        </Button>
      </div>
    </Modal>
  );
}
