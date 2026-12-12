import {
  createDocumentKey,
  decryptText,
  deriveKey,
  encryptText,
  openDocumentKey,
  type FieldContext,
} from '@sealdoc/crypto';
import type { DocumentDoc, ObjectId, WithId } from '@sealdoc/db';
import { userKeyFor, type AppContext } from '../context';

/** The keys a request needs for one user's documents. Derived per request; never stored. */
export interface UserKeys {
  userKey: Buffer;
  /** Encrypts small fields such as titles and file names. */
  fields: Buffer;
  /** Keys the HMACs used for duplicate detection and keyword lookup. */
  blind: Buffer;
}

export async function keysFor(ctx: AppContext, userId: ObjectId): Promise<UserKeys> {
  const userKey = await userKeyFor(ctx, userId);
  return {
    userKey,
    fields: deriveKey(userKey, 'fields'),
    blind: deriveKey(userKey, 'blind-index'),
  };
}

export function docField(id: ObjectId, field: string): FieldContext {
  return { collection: 'documents', id: id.toHexString(), field };
}

export function newDocumentKey(keys: UserKeys, id: ObjectId) {
  return createDocumentKey(keys.userKey, id.toHexString());
}

export function documentKey(keys: UserKeys, doc: Pick<DocumentDoc, '_id' | 'encryption'>): Buffer {
  return openDocumentKey(keys.userKey, doc._id.toHexString(), doc.encryption.wrappedDek);
}

export function encryptDocField(keys: UserKeys, id: ObjectId, field: string, value: string) {
  return encryptText(keys.fields, value, docField(id, field));
}

/** The view of a document the web app gets: names decrypted, internals left out. */
export function documentView(keys: UserKeys, doc: WithId<DocumentDoc>) {
  return {
    id: doc._id.toHexString(),
    title: decryptText(keys.fields, doc.titleEnc, docField(doc._id, 'titleEnc')),
    fileName: decryptText(keys.fields, doc.fileNameEnc, docField(doc._id, 'fileNameEnc')),
    format: doc.format,
    sizeBytes: doc.sizeBytes,
    pageCount: doc.pageCount,
    status: doc.status,
    processing: {
      stage: doc.processing.stage,
      progress: doc.processing.progress,
      error: doc.processing.error,
    },
    folderId: doc.folderId?.toHexString() ?? null,
    labelIds: doc.labelIds.map((id) => id.toHexString()),
    currentVersionId: doc.currentVersionId?.toHexString() ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}
