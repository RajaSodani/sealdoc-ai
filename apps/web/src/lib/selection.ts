'use client';

import { MAX_QUOTE_CHARS } from '@sealdoc/shared';
import { useSyncExternalStore } from 'react';
import type { Quote } from './types';

/**
 * The document text the user selected, shown above the chat box as the passage the
 * next question is about. Held in memory only, like citation targets: it holds
 * document text, so never the URL or browser storage.
 */
let quote: Quote | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function setQuote(next: Quote): void {
  const text = next.text.replace(/\s+/g, ' ').trim().slice(0, MAX_QUOTE_CHARS);
  if (text.length < 2 || (quote?.documentId === next.documentId && quote.text === text)) return;
  quote = { documentId: next.documentId, text };
  emit();
}

export function clearQuote(): void {
  if (!quote) return;
  quote = null;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The current selection, if it comes from one of `documentIds`. */
export function useQuote(documentIds: string[]): Quote | null {
  const q = useSyncExternalStore(
    subscribe,
    () => quote,
    () => null,
  );
  return q && documentIds.includes(q.documentId) ? q : null;
}
