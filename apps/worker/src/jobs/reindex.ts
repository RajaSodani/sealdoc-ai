import { openDocumentKey, wipe } from '@sealdoc/crypto';
import { forUser, ObjectId } from '@sealdoc/db';
import type { JobOutcome } from '@sealdoc/jobs';
import { readVersionText } from '@sealdoc/storage';
import { userKeyFor, type WorkerContext } from '../context';
import { indexVersion } from './indexing';
import type { Stage } from './runner';

/**
 * Rebuilds a document's chunks for a newly accepted version. Skips when the document has
 * moved on to another version since (a later job handles that one) or was deleted.
 */
export async function runReindex(
  ctx: WorkerContext,
  payload: { documentId: string; userId: string; versionId: string },
): Promise<JobOutcome> {
  const scope = forUser(ctx.mongo.db, new ObjectId(payload.userId));
  const versionId = new ObjectId(payload.versionId);
  const doc = await scope.documents.findOne({
    _id: new ObjectId(payload.documentId),
    deletedAt: null,
    currentVersionId: versionId,
  });
  if (!doc) return 'skipped';
  const already = await scope.documentChunks.countDocuments({ documentId: doc._id, versionId });
  if (already > 0) return 'skipped';
  const version = await scope.documentVersions.findOne({ _id: versionId, documentId: doc._id });
  if (!version) return 'skipped';

  const report = async (stage: Stage, progress: number) => {
    await scope.documents.updateOne(
      { _id: doc._id, currentVersionId: versionId },
      { $set: { 'processing.stage': stage, 'processing.progress': Math.round(progress) } },
    );
  };
  const userKey = await userKeyFor(ctx, doc.userId);
  const dek = openDocumentKey(userKey, doc._id.toHexString(), doc.encryption.wrappedDek);
  try {
    const markdown = await readVersionText(ctx.mongo.db, version, dek);
    await indexVersion(
      ctx,
      scope,
      { userKey, dek },
      { documentId: doc._id, versionId, markdown },
      report,
    );
    await scope.documents.updateOne(
      { _id: doc._id },
      { $set: { 'processing.stage': null, 'processing.progress': 100, updatedAt: new Date() } },
    );
    return 'done';
  } catch (err) {
    ctx.log.warn('reindex failed', {
      type: err instanceof Error ? err.name : typeof err,
      documentId: payload.documentId,
    });
    return 'retry';
  } finally {
    wipe(dek);
  }
}
