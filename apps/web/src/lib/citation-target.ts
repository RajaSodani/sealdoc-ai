'use client';

import { useSyncExternalStore } from 'react';

/** A cited passage to highlight when its document is on screen. */
export interface CitationTarget {
  documentId: string;
  page: number | null;
  passage: string;
  /** The sentence that cites the passage, to pick the lines that support it. */
  claim: string;
}

/**
 * Held in memory only, never in the URL or browser storage, because it holds document
 * text. It survives the client-side move from a chat to the document page, and is
 * gone after a reload, which then opens the document without a highlight.
 */
let target: CitationTarget | null = null;
const listeners = new Set<() => void>();

export function showCitation(next: CitationTarget): void {
  target = next;
  for (const l of listeners) l();
}

export function clearCitation(): void {
  target = null;
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The pending citation for this document, if any. */
export function useCitationTarget(documentId: string): CitationTarget | null {
  const t = useSyncExternalStore(
    subscribe,
    () => target,
    () => null,
  );
  return t?.documentId === documentId ? t : null;
}
