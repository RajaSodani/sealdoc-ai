'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, errorMessage } from '@/lib/api';
import { linesSupporting, passageLines } from '@/lib/cite-match';
import { scrollToCenter } from '@/lib/scroll';
import { showCitation } from '@/lib/citation-target';
import type { Citation } from '@/lib/types';
import { Modal } from './dialog';
import { Alert, Button } from './ui';

interface Passage {
  documentId: string;
  title: string;
  text: string;
  page: number | null;
  current: boolean;
}

const BLOCKS = 'p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote';

/**
 * The sentence a chip belongs to: the text of its paragraph (or list item, or cell) up
 * to the chip, from the last sentence end, without the text of other chips.
 */
function claimBefore(chip: HTMLElement): string {
  const block = chip.closest(BLOCKS);
  if (!block) return '';
  let text = '';
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (chip.contains(node)) break;
    if (node.parentElement?.closest('[data-citation]')) continue;
    text += node.textContent ?? '';
  }
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const last = sentences.at(-1) ?? '';
  return last.length < 15 ? sentences.slice(-2).join(' ') : last;
}

/**
 * A citation in an answer. Beside its own document (the side chat), it scrolls the
 * document to the cited lines and flashes them. Elsewhere, or if the passage cannot be
 * loaded (the document changed since), it opens the passage in a dialog instead.
 */
export function CitationChip({ n, citation }: { n: number; citation: Citation }) {
  const pathname = usePathname();
  const [claim, setClaim] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onClick = async (chip: HTMLElement) => {
    const said = claimBefore(chip);
    if (pathname !== `/documents/${citation.documentId}`) {
      setClaim(said);
      return;
    }
    setBusy(true);
    try {
      const { passage } = await api.get<{ passage: Passage }>(
        `/documents/${citation.documentId}/passages/${citation.chunkId}`,
      );
      if (!passage.current) throw new Error('older version');
      showCitation({
        documentId: citation.documentId,
        page: citation.page ?? passage.page,
        passage: passage.text,
        claim: said,
      });
    } catch {
      setClaim(said);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        data-citation=""
        data-testid="citation-chip"
        aria-busy={busy || undefined}
        onClick={(e) => void onClick(e.currentTarget)}
        className="mx-0.5 inline-flex items-center rounded-full bg-gold/15 px-1.5 align-baseline text-[11.5px] font-semibold text-gold-ink hover:bg-gold/25 focus-visible:outline-2 focus-visible:outline-gold aria-busy:opacity-60"
        aria-label={`Source ${n}${citation.page ? `, page ${citation.page}` : ''}`}
      >
        {n}
        {citation.page ? ` · p.${citation.page}` : ''}
      </button>
      {claim !== null && (
        <SourceDialog n={n} citation={citation} claim={claim} onClose={() => setClaim(null)} />
      )}
    </>
  );
}

function SourceDialog({
  n,
  citation,
  claim,
  onClose,
}: {
  n: number;
  citation: Citation;
  claim: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [passage, setPassage] = useState<Passage | null>(null);
  const [error, setError] = useState<'gone' | string | null>(null);
  const firstMark = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    let live = true;
    api
      .get<{ passage: Passage }>(`/documents/${citation.documentId}/passages/${citation.chunkId}`)
      .then(
        (res) => live && setPassage(res.passage),
        (err: unknown) =>
          live &&
          setError(err instanceof ApiError && err.status === 404 ? 'gone' : errorMessage(err)),
      );
    return () => {
      live = false;
    };
  }, [citation.documentId, citation.chunkId]);

  const lines = useMemo(() => (passage ? passageLines(passage.text) : []), [passage]);
  const marked = useMemo(() => new Set(linesSupporting(lines, claim) ?? []), [lines, claim]);

  useEffect(() => {
    if (firstMark.current) scrollToCenter(firstMark.current);
  }, [marked]);

  const page = citation.page ?? passage?.page ?? null;
  const href = `/documents/${citation.documentId}`;
  const open = () => {
    if (passage) {
      showCitation({ documentId: citation.documentId, page, passage: passage.text, claim });
    }
    onClose();
    if (pathname !== href) router.push(`${href}${page ? `#page-${page}` : ''}`);
  };

  const firstHit = marked.size ? Math.min(...marked) : -1;
  return (
    <Modal
      title={`Source ${n}`}
      description={
        passage ? (
          <>
            <strong className="text-ink">{passage.title}</strong>
            {page ? ` · page ${page}` : ''}
          </>
        ) : error ? undefined : (
          'Opening the passage…'
        )
      }
      onClose={onClose}
      wide
    >
      {error === 'gone' ? (
        <Alert tone="info">
          This passage is no longer stored because the document changed after this answer. Open the
          document to read its current text.
        </Alert>
      ) : error ? (
        <Alert>{error}</Alert>
      ) : null}
      {passage && !passage.current && (
        <Alert tone="info">
          From an earlier version of the document. The current text may differ.
        </Alert>
      )}
      {passage && (
        <div
          className="max-h-[50vh] overflow-y-auto rounded-[var(--radius-btn)] border border-line bg-sunk/50 p-4 text-[14px] leading-relaxed"
          data-testid="citation-passage"
        >
          {lines.map((line, i) => {
            const hit = marked.has(i);
            return (
              <p
                key={i}
                ref={i === firstHit ? firstMark : undefined}
                className={`mb-1.5 rounded px-1 ${hit ? 'bg-gold/25 text-ink' : 'text-muted'}`}
                data-cited={hit ? '' : undefined}
              >
                {line}
              </p>
            );
          })}
        </div>
      )}
      {marked.size > 0 && (
        <p className="text-[12.5px] text-muted">
          Highlighted: the lines that best match the sentence citing this source.
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
        <Button data-autofocus onClick={open} disabled={!passage && !error}>
          {passage ? 'Show in document' : 'Open document'}
        </Button>
      </div>
    </Modal>
  );
}
