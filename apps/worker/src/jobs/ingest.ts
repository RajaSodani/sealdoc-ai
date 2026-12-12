import { openDocumentKey, wipe } from '@sealdoc/crypto';
import { ObjectId } from '@sealdoc/db';
import { ExtractionError } from '@sealdoc/ingest';
import { deleteVersion, getFile, readAllDecrypted, saveVersion } from '@sealdoc/storage';
import { userKeyFor, type WorkerContext } from '../context';
import { extractInSandbox } from '../extract/sandbox';
import { PermanentJobError } from './errors';
import type { IngestJob, IngestResult } from './runner';

export type IngestHandler = (ctx: WorkerContext, job: IngestJob) => Promise<IngestResult>;

/**
 * Decrypts the uploaded file, extracts its text in the sandbox, and stores that text,
 * encrypted with the document key, as version 1. Safe to run again: an earlier version 1
 * from a failed attempt is replaced.
 */
export const ingestDocument: IngestHandler = async (ctx, { doc, scope, report }) => {
  const db = ctx.mongo.db;
  await report('extract', 5);
  const userKey = await userKeyFor(ctx, doc.userId);
  const dek = openDocumentKey(userKey, doc._id.toHexString(), doc.encryption.wrappedDek);
  try {
    const file = doc.storage.fileId ? await getFile(db, doc.storage.fileId) : null;
    if (!file) throw new PermanentJobError('file_missing');
    const bytes = await readAllDecrypted(db, file, dek);
    await report('extract', 15);

    let extraction;
    try {
      extraction = await extractInSandbox(doc.format, bytes);
    } catch (err) {
      if (err instanceof ExtractionError) throw new PermanentJobError(err.code);
      throw err;
    } finally {
      bytes.fill(0);
    }
    await report('extract', 85);

    const earlier = await scope.documentVersions.findOne(
      { documentId: doc._id, versionNo: 1 },
      { projection: { _id: 1, contentFileId: 1 } },
    );
    if (earlier) await deleteVersion(db, scope, earlier);
    const versionId = new ObjectId();
    await saveVersion(db, scope, dek, {
      _id: versionId,
      documentId: doc._id,
      versionNo: 1,
      source: 'extraction',
      content: extraction.markdown,
    });
    // Pages with no text layer; OCR reads them in a later stage.
    await scope.documents.updateOne(
      { _id: doc._id },
      { $set: { 'processing.ocrPages': extraction.emptyPages.length } },
    );
    await report('extract', 95);
    return { pageCount: extraction.pageCount, currentVersionId: versionId };
  } finally {
    wipe(dek);
  }
};
