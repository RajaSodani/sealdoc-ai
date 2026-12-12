import {
  blindIndexTokens,
  decryptBytes,
  decryptJson,
  decryptText,
  encryptBytes,
  encryptJson,
  encryptText,
  type FieldContext,
} from '@sealdoc/crypto';
import { ObjectId, type DocumentChunkDoc, type UserScope, type WithId } from '@sealdoc/db';

function chunkField(id: ObjectId, field: string): FieldContext {
  return { collection: 'documentChunks', id: id.toHexString(), field };
}

export interface NewChunk {
  ordinal: number;
  text: string;
  pageStart: number | null;
  pageEnd: number | null;
  sectionPath: string[];
  tokenCount: number;
  embedding: Float32Array | null;
}

/** A chunk decrypted in memory for retrieval. Never stored or logged in this form. */
export interface OpenChunk {
  id: ObjectId;
  documentId: ObjectId;
  versionId: ObjectId;
  ordinal: number;
  pageStart: number | null;
  pageEnd: number | null;
  sectionPath: string[];
  text: string;
  embedding: Float32Array | null;
  /** Keyword HMACs, compared with a query's HMACs without decrypting anything. */
  blindIndex: string[];
}

function embeddingBytes(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

export interface ChunkTarget {
  documentId: ObjectId;
  versionId: ObjectId;
  embeddingModel: string | null;
}

/**
 * Stores a batch of chunks for one document version. Text, headings and embeddings are
 * encrypted with the document key; keyword tokens are HMACs under the user's blind-index key.
 */
export async function insertChunks(
  scope: UserScope,
  dek: Buffer,
  blindKey: Buffer,
  target: ChunkTarget,
  chunks: NewChunk[],
): Promise<number> {
  const now = new Date();
  const rows = chunks.map((c) => {
    const _id = new ObjectId();
    return {
      _id,
      documentId: target.documentId,
      versionId: target.versionId,
      ordinal: c.ordinal,
      pageStart: c.pageStart,
      pageEnd: c.pageEnd,
      sectionPathEnc:
        c.sectionPath.length > 0
          ? encryptJson(dek, c.sectionPath, chunkField(_id, 'sectionPathEnc'))
          : null,
      textEnc: encryptText(dek, c.text, chunkField(_id, 'textEnc')),
      tokenCount: c.tokenCount,
      embeddingEnc: c.embedding
        ? encryptBytes(dek, embeddingBytes(c.embedding), chunkField(_id, 'embeddingEnc'))
        : null,
      embeddingModel: c.embedding ? target.embeddingModel : null,
      blindIndex: blindIndexTokens(blindKey, c.text, 400),
      createdAt: now,
    };
  });
  // Batches keep each insert well under MongoDB's 48 MB message limit.
  for (let i = 0; i < rows.length; i += 500) {
    await scope.documentChunks.insertMany(rows.slice(i, i + 500));
  }
  return rows.length;
}

/**
 * Removes a document's chunks from every version but `keep`. Called after the new
 * version's chunks are all in, so chat never finds the document without chunks.
 */
export async function removeOtherChunks(
  scope: UserScope,
  documentId: ObjectId,
  keep: ObjectId,
): Promise<void> {
  await scope.documentChunks.deleteMany({ documentId, versionId: { $ne: keep } });
}

/** Replaces all of a document's chunks at once: for small texts and tests. */
export async function replaceChunks(
  scope: UserScope,
  dek: Buffer,
  blindKey: Buffer,
  target: ChunkTarget,
  chunks: NewChunk[],
): Promise<number> {
  await scope.documentChunks.deleteMany({
    documentId: target.documentId,
    versionId: target.versionId,
  });
  const n = await insertChunks(scope, dek, blindKey, target, chunks);
  await removeOtherChunks(scope, target.documentId, target.versionId);
  return n;
}

/** Decrypts only a chunk's embedding: enough to score it without reading its text. */
export function openEmbedding(dek: Buffer, row: WithId<DocumentChunkDoc>): Float32Array | null {
  if (!row.embeddingEnc) return null;
  const bytes = decryptBytes(dek, row.embeddingEnc, chunkField(row._id, 'embeddingEnc'));
  // Copy into an aligned buffer: Float32Array needs a 4-byte aligned offset.
  const aligned = new ArrayBuffer(bytes.length);
  new Uint8Array(aligned).set(bytes);
  bytes.fill(0);
  return new Float32Array(aligned);
}

export function openChunk(dek: Buffer, row: WithId<DocumentChunkDoc>): OpenChunk {
  const embedding = openEmbedding(dek, row);
  return {
    id: row._id,
    documentId: row.documentId,
    versionId: row.versionId,
    ordinal: row.ordinal,
    pageStart: row.pageStart,
    pageEnd: row.pageEnd,
    sectionPath: row.sectionPathEnc
      ? decryptJson<string[]>(dek, row.sectionPathEnc, chunkField(row._id, 'sectionPathEnc'))
      : [],
    text: decryptText(dek, row.textEnc, chunkField(row._id, 'textEnc')),
    embedding,
    blindIndex: row.blindIndex,
  };
}

/** Reads and decrypts every chunk of a document's current version. */
export async function loadChunks(
  scope: UserScope,
  dek: Buffer,
  documentId: ObjectId,
  versionId: ObjectId,
): Promise<OpenChunk[]> {
  const rows = await scope.documentChunks
    .find({ documentId, versionId })
    .sort({ ordinal: 1 })
    .toArray();
  return rows.map((r) => openChunk(dek, r));
}
