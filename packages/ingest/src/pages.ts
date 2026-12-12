import { pageMarker } from './types';

const MARKER = /<!-- page: (\d+) -->/g;

/**
 * Puts text into pages of a Markdown document that came out empty (scanned pages after
 * OCR). Pages that already have text are left alone.
 */
export function fillPages(markdown: string, texts: Map<number, string>): string {
  if (texts.size === 0) return markdown;
  const parts = markdown.split(MARKER);
  // split() with a capture group gives: [before, n1, body1, n2, body2, ...]
  let out = parts[0] ?? '';
  for (let i = 1; i < parts.length; i += 2) {
    const n = Number(parts[i]);
    const body = parts[i + 1] ?? '';
    const fill = texts.get(n);
    out += pageMarker(n);
    out += fill !== undefined && body.trim() === '' ? `\n\n${fill.trim()}\n\n` : body;
  }
  return out.replace(/\n{3,}$/, '\n\n').replace(/\n*$/, '\n');
}
