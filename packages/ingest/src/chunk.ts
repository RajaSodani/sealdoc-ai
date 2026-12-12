import { pageMarker } from './types';

export interface Chunk {
  ordinal: number;
  text: string;
  pageStart: number | null;
  pageEnd: number | null;
  /** Headings the chunk sits under, outermost first. */
  sectionPath: string[];
  /** Rough token count (characters / 4), for budgeting prompts. */
  tokenCount: number;
}

export interface ChunkOptions {
  /** Target size of a chunk in characters (about 4 characters a token). */
  maxChars?: number;
  /** Characters of the previous chunk repeated at the start of the next, so ideas are not cut in half. */
  overlapChars?: number;
}

interface Block {
  text: string;
  page: number | null;
  path: string[];
  /** Tail repeated from the previous chunk. */
  carried?: boolean;
}

const MARKER = /^<!-- page: (\d+) -->$/;

/** Paragraphs with the page and heading path each one sits under, one at a time. */
function* blocks(markdown: string): Generator<Block> {
  let page: number | null = null;
  const path: string[] = [];
  for (const raw of markdown.split(/\n{2,}/)) {
    const text = raw.trim();
    if (!text) continue;
    const marker = MARKER.exec(text);
    if (marker) {
      page = Number(marker[1]);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(text);
    if (heading?.[1] && heading[2] && !text.includes('\n')) {
      path.length = Math.min(path.length, heading[1].length - 1);
      path[heading[1].length - 1] = heading[2].trim();
    }
    yield { text, page, path: path.filter(Boolean) };
  }
}

/** Cuts a block longer than `max` at sentence ends where it can, else at spaces. */
function split(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('\n'));
    if (cut < max / 2) cut = window.lastIndexOf(' ');
    if (cut < max / 2) cut = max - 1;
    pieces.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1);
  }
  if (rest.trim()) pieces.push(rest.trim());
  return pieces;
}

/**
 * Splits a Markdown document (with page markers) into chunks for retrieval. Every
 * paragraph lands in at least one chunk, each chunk knows its pages and headings, and
 * neighbouring chunks overlap a little.
 */
export function chunkMarkdown(markdown: string, options: ChunkOptions = {}): Chunk[] {
  return [...chunksOf(markdown, options)];
}

/** Rough number of chunks a text gives, for progress reporting. */
export function estimateChunks(markdown: string, options: ChunkOptions = {}): number {
  const maxChars = options.maxChars ?? DEFAULT_MAX;
  const overlap = options.overlapChars ?? DEFAULT_OVERLAP;
  return Math.max(1, Math.ceil(markdown.length / Math.max(1, maxChars - overlap)));
}

const DEFAULT_MAX = 2400;
const DEFAULT_OVERLAP = 300;

/**
 * The same chunks one at a time, so a 100 MB document never has all of its chunks in
 * memory at once.
 */
export function* chunksOf(markdown: string, options: ChunkOptions = {}): Generator<Chunk> {
  const maxChars = options.maxChars ?? DEFAULT_MAX;
  const overlap = options.overlapChars ?? DEFAULT_OVERLAP;
  let ordinal = 0;
  let ready: Chunk | null = null;
  let parts: Block[] = [];
  let size = 0;

  const flush = () => {
    if (parts.length === 0) return;
    // Where a chunk crosses a page, the marker stays in its text, so a citation can name
    // the exact page the matching words are on.
    let text = '';
    let page: number | null = null;
    parts.forEach((p, i) => {
      if (i > 0 && p.page !== null && p.page !== page) text += `\n\n${pageMarker(p.page)}`;
      text += (i > 0 ? '\n\n' : '') + p.text;
      page = p.page ?? page;
    });
    // Pages of the chunk's own text: the carried-over tail belongs to the previous chunk.
    const own = parts.some((p) => !p.carried) ? parts.filter((p) => !p.carried) : parts;
    const pages = own.map((p) => p.page).filter((p): p is number => p !== null);
    ready = {
      ordinal: ordinal++,
      text,
      pageStart: pages.length ? Math.min(...pages) : null,
      pageEnd: pages.length ? Math.max(...pages) : null,
      // Headings of the chunk's own first paragraph, not of the carried-over tail.
      sectionPath: (parts.find((p) => !p.carried) ?? parts[0])?.path ?? [],
      tokenCount: Math.ceil(text.length / 4),
    };
    const last = parts[parts.length - 1];
    // Carry the tail of the last paragraph into the next chunk as context.
    parts =
      last && overlap > 0 ? [{ ...last, text: last.text.slice(-overlap), carried: true }] : [];
    size = parts[0]?.text.length ?? 0;
  };

  for (const block of blocks(markdown)) {
    for (const piece of split(block.text, maxChars - overlap)) {
      if (size + piece.length > maxChars) {
        flush();
        if (ready) yield ready;
        ready = null;
      }
      parts.push({ ...block, text: piece, carried: false });
      size += piece.length + 2;
    }
  }
  // The final carry-over alone adds nothing new.
  if (parts.some((p) => !p.carried)) {
    flush();
    if (ready) yield ready;
  }
}
