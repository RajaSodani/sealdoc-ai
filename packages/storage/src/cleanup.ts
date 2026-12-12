import { collection, type Db } from '@sealdoc/db';
import { deleteEncryptedFile, staleUnfinishedFiles } from './encrypted-files';

/** Uploads not finished within this time are removed. */
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Removes uploads that were never finished: the document record and every stored segment.
 * Safe to run at any time and from several processes at once.
 */
export async function removeAbandonedUploads(
  db: Db,
  now = new Date(),
): Promise<{ documents: number; files: number }> {
  const cutoff = new Date(now.getTime() - UPLOAD_TTL_MS);
  const documents = collection(db, 'documents');

  const stale = await documents
    .find(
      { status: 'uploading', createdAt: { $lt: cutoff } },
      { projection: { _id: 1, 'storage.fileId': 1 } },
    )
    .limit(500)
    .toArray();
  let removedDocs = 0;
  for (const doc of stale) {
    // Delete only if it is still unfinished, in case it completed a moment ago.
    const res = await documents.deleteOne({ _id: doc._id, status: 'uploading' });
    if (res.deletedCount === 1) {
      removedDocs += 1;
      if (doc.storage.fileId) await deleteEncryptedFile(db, doc.storage.fileId);
    }
  }

  // Files left behind without a document (a crash between steps).
  let removedFiles = 0;
  for (const file of await staleUnfinishedFiles(db, cutoff)) {
    const owner = await documents.findOne(
      { 'storage.fileId': file._id, status: { $ne: 'uploading' } },
      { projection: { _id: 1 } },
    );
    if (owner) continue;
    await deleteEncryptedFile(db, file._id);
    removedFiles += 1;
  }
  return { documents: removedDocs, files: removedFiles };
}
