import { createHash } from 'node:crypto';
import {
  DecryptionError,
  RECORD_OVERHEAD,
  decryptSegment,
  encryptSegment,
  encryptedSize,
  segmentCount,
  segmentPlainLength,
  toBuffer,
  type SegmentContext,
} from '@sealdoc/crypto';
import { DOCUMENT_FILES_BUCKET, type Db } from '@sealdoc/db';
import { ENCRYPTION_SEGMENT_BYTES } from '@sealdoc/shared';
import { Binary, ObjectId, type ClientSession } from 'mongodb';

/*
 * Encrypted content lives in the documentFiles GridFS bucket, but is written directly:
 * GridFS chunk n is encrypted segment n (iv | ciphertext | tag). That lets an upload send
 * parts in any order and retry any of them, and lets a reader decrypt one chunk at a time.
 * The files record holds no file name and no plaintext metadata beyond the size.
 */

export interface FileRecord {
  _id: ObjectId;
  /** Stored (encrypted) length, so standard GridFS tools read the bytes correctly. */
  length: number;
  chunkSize: number;
  uploadDate: Date;
  metadata: {
    userId: ObjectId;
    /** The document or version the segments are bound to (their AAD). */
    objectId: string;
    plaintextSize: number;
    segmentBytes: number;
    /** False until every segment has been written and checked. */
    complete: boolean;
  };
}

interface ChunkRecord {
  _id: ObjectId;
  files_id: ObjectId;
  n: number;
  data: Binary;
}

const files = (db: Db) => db.collection<FileRecord>(`${DOCUMENT_FILES_BUCKET}.files`);
const chunks = (db: Db) => db.collection<ChunkRecord>(`${DOCUMENT_FILES_BUCKET}.chunks`);

export interface NewEncryptedFile {
  userId: ObjectId;
  objectId: string;
  plaintextSize: number;
  segmentBytes?: number;
}

export function segmentContext(file: Pick<FileRecord, 'metadata'>): SegmentContext {
  return {
    objectId: file.metadata.objectId,
    plaintextSize: file.metadata.plaintextSize,
    segmentBytes: file.metadata.segmentBytes,
  };
}

/** Creates the files record of an empty encrypted file and returns its id. */
export async function createEncryptedFile(
  db: Db,
  input: NewEncryptedFile,
  session?: ClientSession,
): Promise<ObjectId> {
  const segmentBytes = input.segmentBytes ?? ENCRYPTION_SEGMENT_BYTES;
  const ctx: SegmentContext = {
    objectId: input.objectId,
    plaintextSize: input.plaintextSize,
    segmentBytes,
  };
  const _id = new ObjectId();
  await files(db).insertOne(
    {
      _id,
      length: encryptedSize(ctx),
      chunkSize: segmentBytes + RECORD_OVERHEAD,
      uploadDate: new Date(),
      metadata: {
        userId: input.userId,
        objectId: input.objectId,
        plaintextSize: input.plaintextSize,
        segmentBytes,
        complete: false,
      },
    },
    session ? { session } : {},
  );
  return _id;
}

export async function getFile(db: Db, fileId: ObjectId): Promise<FileRecord | null> {
  return files(db).findOne({ _id: fileId });
}

/**
 * Encrypts `plaintext` as consecutive segments starting at `firstSegment` and stores them.
 * Writing the same segments again replaces them, so a retried part is harmless.
 */
export async function writeSegments(
  db: Db,
  file: FileRecord,
  key: Buffer,
  firstSegment: number,
  plaintext: Buffer,
): Promise<void> {
  const ctx = segmentContext(file);
  const ops = [];
  let offset = 0;
  let index = firstSegment;
  while (offset < plaintext.length) {
    const length = segmentPlainLength(ctx, index);
    const segment = plaintext.subarray(offset, offset + length);
    if (segment.length !== length) throw new RangeError(`segment ${index} is incomplete`);
    const data = new Binary(encryptSegment(key, ctx, index, segment));
    ops.push({
      updateOne: {
        filter: { files_id: file._id, n: index },
        update: { $set: { data }, $setOnInsert: { _id: new ObjectId() } },
        upsert: true,
      },
    });
    offset += length;
    index += 1;
  }
  if (ops.length > 0) await chunks(db).bulkWrite(ops, { ordered: false });
}

/** Which segments of the file are stored, in order. */
export async function storedSegments(db: Db, fileId: ObjectId): Promise<number[]> {
  const rows = await chunks(db)
    .find({ files_id: fileId }, { projection: { n: 1 }, sort: { n: 1 } })
    .toArray();
  return rows.map((r) => r.n);
}

/** True when every segment from 0 to the last is present. */
export async function hasAllSegments(db: Db, file: FileRecord): Promise<boolean> {
  const stored = await storedSegments(db, file._id);
  const count = segmentCount(segmentContext(file));
  return stored.length === count && stored.every((n, i) => n === i);
}

/**
 * Decrypts the file one segment at a time. Fails with DecryptionError on a missing,
 * extra, reordered or altered segment.
 */
export async function* readDecrypted(
  db: Db,
  file: FileRecord,
  key: Buffer,
): AsyncGenerator<Buffer, void, undefined> {
  const ctx = segmentContext(file);
  const count = segmentCount(ctx);
  const cursor = chunks(db).find({ files_id: file._id }, { sort: { n: 1 }, batchSize: 4 });
  let expected = 0;
  try {
    for await (const chunk of cursor) {
      if (chunk.n !== expected || expected >= count) {
        throw new DecryptionError(`unexpected segment ${chunk.n}`);
      }
      yield decryptSegment(key, ctx, expected, toBuffer(chunk.data));
      expected += 1;
    }
  } finally {
    await cursor.close();
  }
  if (expected !== count) throw new DecryptionError('file is incomplete');
}

/** Decrypts the whole file into memory. For small files only; stream large ones. */
export async function readAllDecrypted(db: Db, file: FileRecord, key: Buffer): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of readDecrypted(db, file, key)) parts.push(part);
  return Buffer.concat(parts);
}

/** SHA-256 (hex) of the plaintext, computed while decrypting. */
export async function plaintextSha256(db: Db, file: FileRecord, key: Buffer): Promise<string> {
  const hash = createHash('sha256');
  for await (const part of readDecrypted(db, file, key)) hash.update(part);
  return hash.digest('hex');
}

export async function markComplete(db: Db, fileId: ObjectId): Promise<void> {
  await files(db).updateOne({ _id: fileId }, { $set: { 'metadata.complete': true } });
}

/** Removes the file and all of its segments. */
export async function deleteEncryptedFile(db: Db, fileId: ObjectId): Promise<void> {
  await chunks(db).deleteMany({ files_id: fileId });
  await files(db).deleteOne({ _id: fileId });
}

/** Unfinished files older than the cutoff: abandoned uploads to remove. */
export async function staleUnfinishedFiles(db: Db, olderThan: Date): Promise<FileRecord[]> {
  return files(db)
    .find({ 'metadata.complete': false, uploadDate: { $lt: olderThan } })
    .limit(500)
    .toArray();
}
