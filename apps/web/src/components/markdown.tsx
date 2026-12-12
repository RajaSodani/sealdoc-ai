'use client';

import Link from 'next/link';
import { Children, isValidElement, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Citation } from '@/lib/types';

/** Turns [1], [2] in answer text into chips that open the cited page. */
function withCitations(children: ReactNode, citations: Citation[]): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child !== 'string') {
      if (isValidElement<{ children?: ReactNode }>(child) && child.props.children) return child;
      return child;
    }
    const parts = child.split(/(\[\d+\])/g);
    return parts.map((part, i) => {
      const m = /^\[(\d+)\]$/.exec(part);
      const c = m ? citations[Number(m[1]) - 1] : undefined;
      if (!m || !c) return part;
      return (
        <Link
          key={i}
          href={`/documents/${c.documentId}${c.page ? `#page-${c.page}` : ''}`}
          className="mx-0.5 inline-flex items-center rounded-full bg-gold/15 px-1.5 align-baseline text-[11.5px] font-semibold text-gold-ink no-underline hover:bg-gold/25"
          data-testid="citation-chip"
          title={c.page ? `Open page ${c.page}` : 'Open the document'}
        >
          {m[1]}
          {c.page ? ` · p.${c.page}` : ''}
        </Link>
      );
    });
  });
}

/**
 * Renders Markdown safely: react-markdown never renders raw HTML, so document or model
 * text cannot inject markup or scripts.
 */
export function Markdown({ text, citations = [] }: { text: string; citations?: Citation[] }) {
  const cite = (children: ReactNode) =>
    citations.length ? withCitations(children, citations) : children;
  return (
    <div className="prose-sealdoc">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p>{cite(children)}</p>,
          li: ({ children }) => <li>{cite(children)}</li>,
          td: ({ children }) => <td>{cite(children)}</td>,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer nofollow">
              {children}
            </a>
          ),
          img: () => null,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
