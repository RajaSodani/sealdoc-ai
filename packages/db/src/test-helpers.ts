import { Binary, ObjectId, type Db } from 'mongodb';
import { inject } from 'vitest';
import { connectMongo, type MongoConnection } from './client';
import { ensureIndexes } from './collections';
import type { DocumentDoc, EncryptedField } from './types';
import type { NewRow } from './scoped';

declare module 'vitest' {
  export interface ProvidedContext {
    mongoUri: string;
  }
}

/** Returns the value or fails the test: keeps tests free of non-null assertions. */
export function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) throw new Error(`expected ${what}`);
  return value;
}

export interface TestDb {
  db: Db;
  conn: MongoConnection;
  stop: () => Promise<void>;
}

/** A fresh database on the shared in-memory MongoDB, with every collection and index in place. */
export async function startTestDb(): Promise<TestDb> {
  const dbName = `sealdoc_test_${new ObjectId().toHexString()}`;
  const conn = await connectMongo({ uri: inject('mongoUri'), dbName, appName: 'sealdoc-test' });
  await ensureIndexes(conn.db);
  return {
    db: conn.db,
    conn,
    stop: async () => {
      await conn.db.dropDatabase();
      await conn.close();
    },
  };
}

/** Stand-in ciphertext: tests here exercise the data layer, not encryption (part 3). */
export function fakeEnc(): EncryptedField {
  return {
    v: 1,
    keyVersion: 1,
    iv: new Binary(Buffer.alloc(12, 1)),
    ct: new Binary(Buffer.from('ciphertext')),
    tag: new Binary(Buffer.alloc(16, 2)),
  };
}

export function newDocument(overrides: Partial<NewRow<DocumentDoc>> = {}): NewRow<DocumentDoc> {
  const now = new Date();
  return {
    folderId: null,
    labelIds: [],
    titleEnc: fakeEnc(),
    fileNameEnc: fakeEnc(),
    mimeType: 'application/pdf',
    format: 'pdf',
    sizeBytes: 1024,
    contentHmac: null,
    pageCount: null,
    status: 'uploading',
    processing: { stage: null, progress: 0, ocrPages: 0, error: null, attempts: 0 },
    encryption: {
      wrappedDek: new Binary(Buffer.alloc(40, 3)),
      alg: 'AES-256-GCM',
      segmentBytes: 1024 * 1024,
      keyVersion: 1,
    },
    storage: { provider: 'gridfs', fileId: null },
    currentVersionId: null,
    deletedAt: null,
    purgeAfter: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

export { ObjectId };
