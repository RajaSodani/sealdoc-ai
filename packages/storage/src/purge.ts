import { collection, type Db, type DocumentDoc, type ObjectId, type WithId } from '@sealdoc/db';
import { deleteEncryptedFile } from './encrypted-files';

/**
 * Removes every trace of one document: chunks, versions and their stored text, the
 * original file, edit proposals that point at it, passages quoted from it in chats, and
 * finally the document row, which holds its wrapped key. The row goes last, so a purge
 * cut short is simply run again.
 */
export async function purgeDocument(
  db: Db,
  doc: Pick<WithId<DocumentDoc>, '_id' | 'userId' | 'storage'>,
): Promise<void> {
  const documentId: ObjectId = doc._id;
  await collection(db, 'documentChunks').deleteMany({ documentId });
  const versions = await collection(db, 'documentVersions')
    .find({ documentId }, { projection: { _id: 1, contentFileId: 1 } })
    .toArray();
  for (const v of versions) {
    if (v.contentFileId) await deleteEncryptedFile(db, v.contentFileId);
  }
  await collection(db, 'documentVersions').deleteMany({ documentId });
  if (doc.storage.fileId) await deleteEncryptedFile(db, doc.storage.fileId);

  await collection(db, 'messages').updateMany(
    { userId: doc.userId, 'proposal.targetDocumentId': documentId },
    { $set: { proposal: null } },
  );
  await collection(db, 'messages').updateMany(
    { userId: doc.userId, 'quote.documentId': documentId },
    { $set: { quote: null } },
  );
  await collection(db, 'messages').updateMany(
    { userId: doc.userId, 'citations.documentId': documentId },
    { $pull: { citations: { documentId } } },
  );
  await collection(db, 'conversations').updateMany(
    { userId: doc.userId, 'scope.documentIds': documentId },
    { $pull: { 'scope.documentIds': documentId } },
  );
  await collection(db, 'documents').deleteOne({ _id: documentId });
}

/** Purges deleted documents whose keep period is over. Returns how many were removed. */
export async function purgeDue(db: Db, now = new Date(), batch = 200): Promise<number> {
  const due = await collection(db, 'documents')
    .find(
      { deletedAt: { $type: 'date' }, purgeAfter: { $lte: now } },
      { projection: { _id: 1, userId: 1, storage: 1 }, limit: batch },
    )
    .toArray();
  for (const doc of due) await purgeDocument(db, doc);
  return due.length;
}
