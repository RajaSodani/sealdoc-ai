import { deriveKey } from '@sealdoc/crypto';
import type { ObjectId, UserScope } from '@sealdoc/db';
import { chunksOf, estimateChunks, type Chunk } from '@sealdoc/ingest';
import { insertChunks, removeOtherChunks } from '@sealdoc/storage';
import type { WorkerContext } from '../context';
import type { Stage } from './runner';

/** Chunks embedded and stored per round: memory stays flat whatever the document size. */
const BATCH = 64;

/**
 * Splits a version's text into chunks, embeds them and stores them encrypted, a batch at
 * a time, then removes the chunks of earlier versions. Used after extraction and after
 * an accepted edit. Chunks of this version left by an earlier failed attempt are cleared.
 */
export async function indexVersion(
  ctx: WorkerContext,
  scope: UserScope,
  keys: { userKey: Buffer; dek: Buffer },
  target: { documentId: ObjectId; versionId: ObjectId; markdown: string },
  report: (stage: Stage, progress: number) => Promise<void>,
): Promise<number> {
  const provider = ctx.ai.embeddings;
  const expected = estimateChunks(target.markdown);
  const blindKey = deriveKey(keys.userKey, 'blind-index');
  await scope.documentChunks.deleteMany({
    documentId: target.documentId,
    versionId: target.versionId,
  });
  await report('embed', 0);

  let stored = 0;
  let batch: Chunk[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const vectors = await provider.embed(batch.map((c) => withHeadings(c.sectionPath, c.text)));
    stored += await insertChunks(
      scope,
      keys.dek,
      blindKey,
      {
        documentId: target.documentId,
        versionId: target.versionId,
        embeddingModel: provider.embeddingModel,
      },
      batch.map((c, i) => ({ ...c, embedding: vectors[i] ?? null })),
    );
    batch = [];
    await report('embed', Math.min(99, (stored / expected) * 100));
  };

  try {
    for (const chunk of chunksOf(target.markdown)) {
      batch.push(chunk);
      if (batch.length >= BATCH) await flush();
    }
    await flush();
    await removeOtherChunks(scope, target.documentId, target.versionId);
    return stored;
  } finally {
    blindKey.fill(0);
  }
}

/** Headings give the embedding context the paragraph alone may lack. */
function withHeadings(path: string[], text: string): string {
  return path.length > 0 ? `${path.join(' > ')}\n\n${text}` : text;
}
