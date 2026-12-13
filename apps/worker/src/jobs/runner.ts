import { forUser, ObjectId, type DocumentDoc, type UserScope, type WithId } from '@sealdoc/db';
import { MAX_ATTEMPTS, type JobOutcome } from '@sealdoc/jobs';
import type { WorkerContext } from '../context';
import { PermanentJobError } from './errors';

export type Stage = NonNullable<DocumentDoc['processing']['stage']>;

export interface IngestJob {
  doc: WithId<DocumentDoc>;
  scope: UserScope;
  /** Saves progress (0 to 100) for the stage; the web app sees it over SSE. */
  report: (stage: Stage, progress: number) => Promise<void>;
}

/**
 * Fields the handler sets on success, besides the status. `mergedInto`: the upload was a
 * newer file for that document and is now its current version, so the upload row goes.
 */
export type IngestResult = Partial<Pick<DocumentDoc, 'pageCount' | 'currentVersionId'>> & {
  mergedInto?: ObjectId;
};

/**
 * Runs one delivery of an ingest job. Each attempt is claimed once: the claim needs the
 * document's attempt count to be at most this delivery's retry number, so a duplicate
 * delivery of the same attempt finds nothing to do.
 */
export async function runIngest(
  ctx: WorkerContext,
  payload: { documentId: string; userId: string },
  retryCount: number,
): Promise<JobOutcome> {
  const scope = forUser(ctx.mongo.db, new ObjectId(payload.userId));
  const documentId = new ObjectId(payload.documentId);
  const doc = await scope.documents.findOneAndUpdate(
    {
      _id: documentId,
      deletedAt: null,
      status: { $in: ['queued', 'processing'] },
      'processing.attempts': { $lte: retryCount },
    },
    {
      $set: {
        status: 'processing',
        'processing.stage': 'extract',
        'processing.progress': 0,
        'processing.error': null,
        'processing.attempts': retryCount + 1,
        updatedAt: new Date(),
      },
    },
  );
  if (!doc) return 'skipped';

  const report = async (stage: Stage, progress: number) => {
    await scope.documents.updateOne(
      { _id: documentId, status: 'processing' },
      {
        $set: {
          'processing.stage': stage,
          'processing.progress': Math.max(0, Math.min(100, Math.round(progress))),
          updatedAt: new Date(),
        },
      },
    );
  };

  try {
    const { mergedInto, ...result } = await ctx.ingest(ctx, { doc, scope, report });
    await scope.documents.updateOne(
      { _id: documentId, status: 'processing' },
      {
        $set: {
          ...result,
          status: 'ready',
          'processing.stage': null,
          'processing.progress': 100,
          'processing.error': null,
          updatedAt: new Date(),
        },
      },
    );
    if (mergedInto) {
      // Ready first (the browser watching the upload sees it), then removed: its text
      // and file now belong to the document it replaced.
      const now = new Date();
      await scope.documents.updateOne(
        { _id: documentId },
        { $set: { deletedAt: now, purgeAfter: now, 'storage.fileId': null, updatedAt: now } },
      );
    }
    return 'done';
  } catch (err) {
    const permanent = err instanceof PermanentJobError;
    const last = permanent || retryCount + 1 >= MAX_ATTEMPTS;
    const code = permanent ? err.code : 'processing_failed';
    ctx.log.warn('ingest attempt failed', {
      documentId: payload.documentId,
      attempt: retryCount + 1,
      code,
      type: err instanceof Error ? err.name : typeof err,
      final: last,
    });
    await scope.documents.updateOne(
      { _id: documentId, status: 'processing' },
      {
        $set: {
          status: last ? 'failed' : 'queued',
          'processing.stage': null,
          'processing.error': code,
          updatedAt: new Date(),
        },
      },
    );
    return last ? 'failed' : 'retry';
  }
}
