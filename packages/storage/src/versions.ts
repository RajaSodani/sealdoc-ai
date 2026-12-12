import { decryptBytes, encryptBytes, type FieldContext } from '@sealdoc/crypto';
import type { Db, DocumentVersionDoc, ObjectId, UserScope, WithId } from '@sealdoc/db';
import {
  createEncryptedFile,
  deleteEncryptedFile,
  getFile,
  markComplete,
  readDecrypted,
  writeSegments,
} from './encrypted-files';

/** Version text up to this size is stored inline (encrypted); larger text goes to GridFS. */
export const INLINE_CONTENT_MAX_BYTES = 8 * 1024 * 1024;

function contentField(versionId: ObjectId): FieldContext {
  return { collection: 'documentVersions', id: versionId.toHexString(), field: 'contentEnc' };
}

export interface NewVersion {
  _id: ObjectId;
  documentId: ObjectId;
  versionNo: number;
  source: DocumentVersionDoc['source'];
  fromMessageId?: ObjectId | null;
  /** Markdown text of the version. */
  content: string;
}

/**
 * Stores a version's text encrypted with the document key. Small text sits in the version
 * record; large text is written as encrypted segments bound to the version id.
 */
export async function saveVersion(
  db: Db,
  scope: UserScope,
  dek: Buffer,
  version: NewVersion,
): Promise<void> {
  const bytes = Buffer.from(version.content, 'utf8');
  let contentEnc: DocumentVersionDoc['contentEnc'] = null;
  let contentFileId: ObjectId | null = null;
  try {
    if (bytes.length <= INLINE_CONTENT_MAX_BYTES) {
      contentEnc = encryptBytes(dek, bytes, contentField(version._id));
    } else {
      contentFileId = await createEncryptedFile(db, {
        userId: scope.userId,
        objectId: version._id.toHexString(),
        plaintextSize: bytes.length,
      });
      const file = await getFile(db, contentFileId);
      if (!file) throw new Error('version file vanished');
      await writeSegments(db, file, dek, 0, bytes);
      await markComplete(db, contentFileId);
    }
    await scope.documentVersions.insertOne({
      _id: version._id,
      documentId: version.documentId,
      versionNo: version.versionNo,
      contentEnc,
      contentFileId,
      sizeBytes: bytes.length,
      source: version.source,
      fromMessageId: version.fromMessageId ?? null,
      createdAt: new Date(),
    });
  } catch (err) {
    if (contentFileId) await deleteEncryptedFile(db, contentFileId);
    throw err;
  } finally {
    bytes.fill(0);
  }
}

/** Removes a version and its stored text. */
export async function deleteVersion(
  db: Db,
  scope: UserScope,
  version: Pick<DocumentVersionDoc, 'contentFileId'> & { _id: ObjectId },
): Promise<void> {
  await scope.documentVersions.deleteOne({ _id: version._id });
  if (version.contentFileId) await deleteEncryptedFile(db, version.contentFileId);
}

/** A version's text, decrypted piece by piece. */
export async function* readVersion(
  db: Db,
  version: WithId<DocumentVersionDoc>,
  dek: Buffer,
): AsyncGenerator<Buffer, void, undefined> {
  if (version.contentEnc) {
    yield decryptBytes(dek, version.contentEnc, contentField(version._id));
    return;
  }
  const file = version.contentFileId ? await getFile(db, version.contentFileId) : null;
  if (!file) throw new Error('version content missing');
  yield* readDecrypted(db, file, dek);
}

export async function readVersionText(
  db: Db,
  version: WithId<DocumentVersionDoc>,
  dek: Buffer,
): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of readVersion(db, version, dek)) parts.push(part);
  return Buffer.concat(parts).toString('utf8');
}
