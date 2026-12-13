'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { api, errorMessage } from '@/lib/api';
import { showCitation } from '@/lib/citation-target';
import type { DocumentView } from '@/lib/types';
import { Alert, Card, Pill } from './ui';

interface Result {
  document: DocumentView;
  titleMatch: boolean;
  hits: number;
  page: number | null;
  snippet: string | null;
  passage: string | null;
}

/** The snippet with the query's words marked. React escapes the text, so this is safe. */
function marked(text: string, query: string): ReactNode {
  const words = query
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (words.length === 0) return text;
  const pattern = new RegExp(`(${words.join('|')})`, 'gi');
  return text.split(pattern).map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded bg-gold/25 px-0.5 text-ink">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

/**
 * Searches every document's title and text. Results replace the document list while a
 * query is typed; opening one jumps to the matching passage and highlights it.
 */
export function LibrarySearch({ onActive }: { onActive: (active: boolean) => void }) {
  const router = useRouter();
  const inputId = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Result[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const q = query.trim();
  const active = q.length >= 2;

  useEffect(() => onActive(active), [active, onActive]);

  useEffect(() => {
    if (!active) return;
    const request = ++latest.current;
    const timer = setTimeout(() => {
      api.post<{ results: Result[] }>('/documents/search', { query: q }).then(
        (res) => {
          if (request !== latest.current) return;
          setResults(res.results);
          setError(null);
        },
        (err: unknown) => request === latest.current && setError(errorMessage(err)),
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [q, active]);

  const open = (r: Result) => {
    const href = `/documents/${r.document.id}`;
    if (r.passage) {
      showCitation({ documentId: r.document.id, page: r.page, passage: r.passage, claim: q });
    }
    router.push(`${href}${r.page ? `#page-${r.page}` : ''}`);
  };

  return (
    <div className="flex flex-col gap-3">
      <label htmlFor={inputId} className="sr-only">
        Search your documents
      </label>
      <div className="relative">
        <span
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted"
        >
          <svg
            viewBox="0 0 20 20"
            width="17"
            height="17"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="8.5" cy="8.5" r="5.5" />
            <path d="m13 13 4 4" strokeLinecap="round" />
          </svg>
        </span>
        <input
          id={inputId}
          type="search"
          value={query}
          maxLength={200}
          placeholder="Search titles and text in all your documents…"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery('');
          }}
          className="min-h-[46px] w-full rounded-[var(--radius-card)] border border-line bg-card pr-4 pl-10 text-[15px] shadow-[var(--shadow-soft)]"
          data-testid="library-search"
        />
      </div>
      {active && error && <Alert>{error}</Alert>}
      {active && results && (
        <Card>
          <p className="border-b border-line px-4 py-2.5 text-[13px] text-muted" role="status">
            {results.length === 0
              ? `Nothing found for “${q}”.`
              : `${results.length} document${results.length === 1 ? '' : 's'} match “${q}”.`}
          </p>
          <ul aria-label="Search results">
            {results.map((r) => (
              <li
                key={r.document.id}
                className="border-b border-line px-4 py-3 last:border-b-0"
                data-testid="search-result"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/documents/${r.document.id}`}
                    onClick={(e) => {
                      e.preventDefault();
                      open(r);
                    }}
                    className="font-semibold text-navy hover:underline"
                  >
                    {marked(r.document.title, q)}
                  </Link>
                  {r.titleMatch && <Pill tone="gold">Title</Pill>}
                  <span className="text-[12.5px] text-muted">
                    {r.document.format.toUpperCase()}
                    {r.page ? ` · page ${r.page}` : ''}
                  </span>
                </div>
                {r.snippet && (
                  <p className="mt-1 text-[14px] leading-relaxed text-muted">
                    {marked(r.snippet, q)}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
