import { decryptText, queryTokens, wipe, words } from '@sealdoc/crypto';
import type { DocumentDoc, ObjectId, UserScope, WithId } from '@sealdoc/db';
import { bestPage } from '../chat/retrieval';
import { documentKey, documentView, type UserKeys } from './keys';

/** Most documents a search returns. */
export const SEARCH_LIMIT = 20;
/** Most matching passages read per search, so one common word cannot read every chunk. */
const MAX_CHUNKS = 2000;

export interface SearchResult {
  document: ReturnType<typeof documentView>;
  /** The query appears in the title or file name. */
  titleMatch: boolean;
  /** Distinct query words found in the best passage (0 for a title-only match). */
  hits: number;
  page: number | null;
  /** A short extract around the first match, for the result list. */
  snippet: string | null;
  /** The whole passage, so the document page can highlight where it is. */
  passage: string | null;
}

const fold = (s: string) => s.normalize('NFKC').toLowerCase();

/** About 220 characters around the first query word in the text, cut at word boundaries. */
export function snippetOf(text: string, query: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const lower = fold(flat);
  const positions = words(query)
    .map((w) => lower.indexOf(w))
    .filter((i) => i >= 0);
  const at = positions.length ? Math.min(...positions) : 0;
  let start = Math.max(0, at - 80);
  let end = Math.min(flat.length, at + 140);
  if (start > 0) start = flat.indexOf(' ', start) + 1 || start;
  if (end < flat.length) end = flat.lastIndexOf(' ', end) > at ? flat.lastIndexOf(' ', end) : end;
  return `${start > 0 ? '…' : ''}${flat.slice(start, end).trim()}${end < flat.length ? '…' : ''}`;
}

/**
 * Searches one user's ready documents: titles and file names (decrypted here), and the
 * text of each document's current version through the keyword blind index, so no plain
 * words are ever stored or compared. Each document appears once, with its best passage.
 */
export async function searchDocuments(
  scope: UserScope,
  keys: UserKeys,
  query: string,
): Promise<SearchResult[]> {
  const docs = await scope.documents
    .find({ deletedAt: null, status: 'ready', replaces: null }, { sort: { updatedAt: -1 } })
    .limit(1000)
    .toArray();
  const byId = new Map<string, WithId<DocumentDoc>>(docs.map((d) => [d._id.toHexString(), d]));
  const needle = fold(query.trim());
  const results = new Map<string, SearchResult>();
  for (const d of docs) {
    const view = documentView(keys, d);
    if (fold(view.title).includes(needle) || fold(view.fileName).includes(needle)) {
      results.set(view.id, {
        document: view,
        titleMatch: true,
        hits: 0,
        page: null,
        snippet: null,
        passage: null,
      });
    }
  }

  // The best passage of each document, current version only, by distinct words matched.
  const tokens = queryTokens(keys.blind, query);
  const best = new Map<string, { chunkId: ObjectId; hits: number }>();
  if (tokens.length > 0) {
    const want = new Set(tokens);
    const cursor = scope.documentChunks
      .find(
        { blindIndex: { $in: tokens } },
        { projection: { documentId: 1, versionId: 1, blindIndex: 1 } },
      )
      .limit(MAX_CHUNKS);
    for await (const c of cursor) {
      const id = c.documentId.toHexString();
      const doc = byId.get(id);
      if (!doc?.currentVersionId?.equals(c.versionId)) continue;
      const hits = new Set(c.blindIndex.filter((t) => want.has(t))).size;
      if (hits > (best.get(id)?.hits ?? 0)) best.set(id, { chunkId: c._id, hits });
    }
  }

  const ranked = [...best.entries()].sort((a, b) => b[1].hits - a[1].hits).slice(0, SEARCH_LIMIT);
  for (const [id, { chunkId, hits }] of ranked) {
    const doc = byId.get(id);
    const chunk = await scope.documentChunks.findOne({ _id: chunkId });
    if (!doc || !chunk) continue;
    const dek = documentKey(keys, doc);
    try {
      const text = decryptText(dek, chunk.textEnc, {
        collection: 'documentChunks',
        id: chunk._id.toHexString(),
        field: 'textEnc',
      });
      const passage = text.replace(/<!-- page: \d+ -->\n*/g, '').trim();
      const found = {
        page: bestPage(text, chunk.pageStart, query),
        snippet: snippetOf(passage, query),
        passage,
        hits,
      };
      const title = results.get(id);
      results.set(
        id,
        title
          ? { ...title, ...found }
          : { document: documentView(keys, doc), titleMatch: false, ...found },
      );
    } finally {
      wipe(dek);
    }
  }

  // Title matches first, then the passages that matched the most words.
  return [...results.values()]
    .sort((a, b) => Number(b.titleMatch) - Number(a.titleMatch) || b.hits - a.hits)
    .slice(0, SEARCH_LIMIT);
}
