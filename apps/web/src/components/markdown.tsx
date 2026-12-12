'use client';

import { Children, useMemo, type ReactNode } from 'react';
import type { Components } from 'react-markdown';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Citation } from '@/lib/types';
import { CitationChip } from './citation';

/** Turns [1], [2] in answer text into chips that open the cited passage. */
function withCitations(children: ReactNode, citations: Citation[]): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child !== 'string') return child;
    const parts = child.split(/(\[\d+\])/g);
    return parts.map((part, i) => {
      const m = /^\[(\d+)\]$/.exec(part);
      const c = m ? citations[Number(m[1]) - 1] : undefined;
      if (!m || !c) return part;
      return <CitationChip key={i} n={Number(m[1])} citation={c} />;
    });
  });
}

const NO_CITATIONS: Citation[] = [];

/**
 * Renders Markdown safely: react-markdown never renders raw HTML, so document or model
 * text cannot inject markup or scripts. The element map is memoised: a new map on every
 * render would remount every paragraph, losing highlights and focus.
 */
export function Markdown({
  text,
  citations = NO_CITATIONS,
}: {
  text: string;
  citations?: Citation[];
}) {
  const components = useMemo<Components>(() => {
    const cite = (children: ReactNode) =>
      citations.length ? withCitations(children, citations) : children;
    return {
      // Markers can sit in any text: paragraphs, lists, tables, headings, bold text.
      p: ({ children }) => <p>{cite(children)}</p>,
      li: ({ children }) => <li>{cite(children)}</li>,
      td: ({ children }) => <td>{cite(children)}</td>,
      th: ({ children }) => <th>{cite(children)}</th>,
      strong: ({ children }) => <strong>{cite(children)}</strong>,
      em: ({ children }) => <em>{cite(children)}</em>,
      h1: ({ children }) => <h1>{cite(children)}</h1>,
      h2: ({ children }) => <h2>{cite(children)}</h2>,
      h3: ({ children }) => <h3>{cite(children)}</h3>,
      h4: ({ children }) => <h4>{cite(children)}</h4>,
      a: ({ href, children }) => (
        <a href={href} target="_blank" rel="noopener noreferrer nofollow">
          {children}
        </a>
      ),
      img: () => null,
    };
  }, [citations]);
  return (
    <div className="prose-sealdoc">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
