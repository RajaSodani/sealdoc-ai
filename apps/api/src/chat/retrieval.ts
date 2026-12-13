import { decryptJson, decryptText, queryTokens, type FieldContext } from '@sealdoc/crypto';
import type { DocumentChunkDoc, DocumentDoc, ObjectId, UserScope, WithId } from '@sealdoc/db';
import { openEmbedding } from '@sealdoc/storage';

/** A document in a chat's scope, with its label for the model (D1, D2, ...). */
export interface ScopeDoc {
  doc: WithId<DocumentDoc>;
  title: string;
  label: string;
  dek: Buffer;
  /**
   * Its current version is not indexed yet (just edited, restored or replaced by a newer
   * file). It gives no passages meanwhile: answers never come from an older version.
   */
  indexing?: boolean;
}

/** Marks documents whose current version has no passages yet. */
export async function markIndexing(scope: UserScope, docs: ScopeDoc[]): Promise<void> {
  for (const d of docs) {
    const current = d.doc.currentVersionId;
    d.indexing =
      !current ||
      (await scope.documentChunks.countDocuments(
        { documentId: d.doc._id, versionId: current },
        { limit: 1 },
      )) === 0;
  }
}

/** A passage given to the model, labelled S1, S2, ... for citations. */
export interface Source {
  label: string;
  docLabel: string;
  title: string;
  documentId: ObjectId;
  versionId: ObjectId;
  chunkId: ObjectId;
  page: number | null;
  sectionPath: string[];
  text: string;
  score: number;
}

/** How much a full keyword match adds to the similarity score. */
const KEYWORD_WEIGHT = 0.15;
/** Passages kept from each document named with @ in the question. */
const PER_MENTION = 2;

function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function wordsOf(text: string): string[] {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu) ?? []
  );
}

/**
 * The page of a chunk that best matches the question: chunks that cross a page keep the
 * page marker in their text, so each part is scored by how many distinct question words
 * it contains.
 */
export function bestPage(text: string, pageStart: number | null, question: string): number | null {
  const parts = text.split(/<!-- page: (\d+) -->/);
  if (parts.length === 1) return pageStart;
  const q = new Set(wordsOf(question));
  let best = { page: pageStart, hits: -1 };
  let page = pageStart;
  for (let i = 0; i < parts.length; i += 2) {
    if (i > 0) page = Number(parts[i - 1]);
    const hits = new Set(wordsOf(parts[i] ?? '').filter((w) => q.has(w))).size;
    if (hits > best.hits) best = { page, hits };
  }
  return best.page;
}

function chunkField(id: ObjectId, field: string): FieldContext {
  return { collection: 'documentChunks', id: id.toHexString(), field };
}

interface Candidate {
  doc: ScopeDoc;
  row: WithId<DocumentChunkDoc>;
  score: number;
}

/** Keeps the best `size` candidates without holding every chunk in memory. */
function keepTop(list: Candidate[], c: Candidate, size: number) {
  if (list.length < size) {
    list.push(c);
    list.sort((x, y) => y.score - x.score);
  } else if (c.score > (list.at(-1)?.score ?? -Infinity)) {
    list[list.length - 1] = c;
    list.sort((x, y) => y.score - x.score);
  }
}

/**
 * Finds the passages that best answer a question, only from the documents in scope.
 * Chunks are decrypted one at a time in memory: embeddings to score them, text only for
 * the winners. Scores mix embedding similarity with exact keyword matches (blind index).
 */
export async function retrieve(
  scope: UserScope,
  blindKey: Buffer,
  docs: ScopeDoc[],
  query: { text: string; embedding: Float32Array | null },
  options: { k?: number; mentioned?: ObjectId[] } = {},
): Promise<Source[]> {
  const k = options.k ?? 8;
  const tokens = new Set(queryTokens(blindKey, query.text));
  const mentioned = new Set(options.mentioned?.map((id) => id.toHexString()));
  const best: Candidate[] = [];
  const pinned: Candidate[] = [];

  for (const d of docs) {
    const isMentioned = mentioned.has(d.doc._id.toHexString());
    const own: Candidate[] = [];
    // Only the current version answers. Passages of older versions may still exist for a
    // moment while the new one is indexed; they are never used.
    const current = d.doc.currentVersionId;
    if (!current || d.indexing) continue;
    const cursor = scope.documentChunks.find({ documentId: d.doc._id, versionId: current });
    for await (const row of cursor) {
      const embedding = openEmbedding(d.dek, row);
      let score = embedding && query.embedding ? cosine(embedding, query.embedding) : 0;
      if (tokens.size > 0) {
        const hits = row.blindIndex.filter((t) => tokens.has(t)).length;
        score += KEYWORD_WEIGHT * (hits / tokens.size);
      }
      const c = { doc: d, row, score };
      keepTop(best, c, k);
      if (isMentioned) keepTop(own, c, PER_MENTION);
    }
    pinned.push(...own);
  }

  // Passages from documents named with @ always make it in.
  const chosen = new Map<string, Candidate>();
  for (const c of pinned) chosen.set(c.row._id.toHexString(), c);
  for (const c of best) {
    if (chosen.size >= Math.max(k, pinned.length)) break;
    chosen.set(c.row._id.toHexString(), c);
  }
  return [...chosen.values()]
    .sort((a, b) => b.score - a.score)
    .map((c, i) => {
      const text = decryptText(c.doc.dek, c.row.textEnc, chunkField(c.row._id, 'textEnc'));
      return {
        label: `S${i + 1}`,
        docLabel: c.doc.label,
        title: c.doc.title,
        documentId: c.row.documentId,
        versionId: c.row.versionId,
        chunkId: c.row._id,
        page: bestPage(text, c.row.pageStart, query.text),
        sectionPath: c.row.sectionPathEnc
          ? decryptJson<string[]>(
              c.doc.dek,
              c.row.sectionPathEnc,
              chunkField(c.row._id, 'sectionPathEnc'),
            )
          : [],
        text,
        score: c.score,
      };
    });
}
