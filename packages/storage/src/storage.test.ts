import { randomBytes } from 'node:crypto';
import { DecryptionError, newKey } from '@sealdoc/crypto';
import { DOCUMENT_FILES_BUCKET, collection, forUser } from '@sealdoc/db';
import { must, newDocument, startTestDb, type TestDb } from '@sealdoc/db/testing';
import { GridFSBucket, ObjectId } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  TextChecker,
  UPLOAD_TTL_MS,
  bytesMatchFormat,
  createEncryptedFile,
  formatFromFileName,
  getFile,
  hasAllSegments,
  plaintextSha256,
  readAllDecrypted,
  removeAbandonedUploads,
  writeSegments,
} from './index';

let t: TestDb;
beforeAll(async () => {
  t = await startTestDb();
});
afterAll(async () => {
  await t.stop();
});

const SEG = 1024; // small segments keep the tests fast

async function newFile(size: number) {
  const userId = new ObjectId();
  const objectId = new ObjectId().toHexString();
  const id = await createEncryptedFile(t.db, {
    userId,
    objectId,
    plaintextSize: size,
    segmentBytes: SEG,
  });
  return must(await getFile(t.db, id), 'file');
}

describe('encrypted files', () => {
  it('round-trips content written in any order, and retried writes are harmless', async () => {
    const key = newKey();
    const data = randomBytes(SEG * 5 + 100);
    const file = await newFile(data.length);
    expect(await hasAllSegments(t.db, file)).toBe(false);
    await writeSegments(t.db, file, key, 3, data.subarray(SEG * 3));
    await writeSegments(t.db, file, key, 0, data.subarray(0, SEG * 3));
    await writeSegments(t.db, file, key, 0, data.subarray(0, SEG * 3));
    expect(await hasAllSegments(t.db, file)).toBe(true);
    expect((await readAllDecrypted(t.db, file, key)).equals(data)).toBe(true);
    const { createHash } = await import('node:crypto');
    expect(await plaintextSha256(t.db, file, key)).toBe(
      createHash('sha256').update(data).digest('hex'),
    );
  });

  it('stores nothing readable: the GridFS bytes do not contain the plaintext', async () => {
    const key = newKey();
    const secret = Buffer.from('Patient: Jane Example, diagnosis: confidential. '.repeat(40));
    const file = await newFile(secret.length);
    await writeSegments(t.db, file, key, 0, secret);
    const bucket = new GridFSBucket(t.db, { bucketName: DOCUMENT_FILES_BUCKET });
    const stored: Buffer[] = [];
    for await (const piece of bucket.openDownloadStream(file._id)) stored.push(piece as Buffer);
    const raw = Buffer.concat(stored);
    expect(raw.length).toBe(file.length);
    expect(raw.includes(Buffer.from('Jane Example'))).toBe(false);
    expect(raw.includes(Buffer.from('confidential'))).toBe(false);
  });

  it('refuses the wrong key, a swapped segment and a missing segment', async () => {
    const key = newKey();
    const data = randomBytes(SEG * 3);
    const file = await newFile(data.length);
    await writeSegments(t.db, file, key, 0, data);
    await expect(readAllDecrypted(t.db, file, newKey())).rejects.toBeInstanceOf(DecryptionError);

    const chunks = t.db.collection(`${DOCUMENT_FILES_BUCKET}.chunks`);
    const [a, b] = await chunks.find({ files_id: file._id }).sort({ n: 1 }).limit(2).toArray();
    await chunks.updateOne({ _id: must(a)._id }, { $set: { data: must(b).data } });
    await expect(readAllDecrypted(t.db, file, key)).rejects.toBeInstanceOf(DecryptionError);

    await writeSegments(t.db, file, key, 0, data.subarray(0, SEG));
    await chunks.deleteOne({ files_id: file._id, n: 2 });
    await expect(readAllDecrypted(t.db, file, key)).rejects.toBeInstanceOf(DecryptionError);
  });

  it('refuses segments copied from another file', async () => {
    const key = newKey();
    const data = randomBytes(SEG);
    const one = await newFile(data.length);
    const two = await newFile(data.length);
    await writeSegments(t.db, one, key, 0, data);
    const chunks = t.db.collection(`${DOCUMENT_FILES_BUCKET}.chunks`);
    const copy = must(await chunks.findOne({ files_id: one._id }));
    await chunks.insertOne({ files_id: two._id, n: 0, data: copy.data });
    await expect(readAllDecrypted(t.db, two, key)).rejects.toBeInstanceOf(DecryptionError);
  });
});

describe('formats', () => {
  it('maps extensions and checks leading bytes', () => {
    expect(formatFromFileName('Report.PDF')).toBe('pdf');
    expect(formatFromFileName('notes.markdown')).toBe('md');
    expect(formatFromFileName('macro.docm')).toBeNull();
    expect(formatFromFileName('noext')).toBeNull();
    expect(bytesMatchFormat('pdf', Buffer.from('%PDF-1.7\n'))).toBe(true);
    expect(bytesMatchFormat('pdf', Buffer.from('MZ\x90\x00'))).toBe(false);
    expect(bytesMatchFormat('docx', Buffer.from([0x50, 0x4b, 3, 4, 0]))).toBe(true);
    expect(bytesMatchFormat('xlsx', Buffer.from('%PDF-'))).toBe(false);
    expect(bytesMatchFormat('txt', Buffer.from('hello'))).toBe(true);
    expect(bytesMatchFormat('csv', Buffer.from([0x61, 0, 0x62]))).toBe(false);
  });

  it('checks UTF-8 across piece boundaries', () => {
    const text = Buffer.from('naïve café ✓');
    const ok = new TextChecker();
    for (let i = 0; i < text.length; i += 1) ok.push(text.subarray(i, i + 1));
    expect(ok.end()).toBe(true);
    const bad = new TextChecker();
    bad.push(Buffer.from([0x68, 0xc3]));
    expect(bad.end()).toBe(false);
    const latin1 = new TextChecker();
    latin1.push(Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20]));
    expect(latin1.end()).toBe(false);
  });
});

describe('abandoned uploads', () => {
  it('removes old unfinished uploads and their segments, and keeps everything else', async () => {
    const key = newKey();
    const user = forUser(t.db, new ObjectId());
    const old = new Date(Date.now() - UPLOAD_TTL_MS - 60_000);

    const fileOld = await newFile(10);
    await writeSegments(t.db, fileOld, key, 0, randomBytes(10));
    const { insertedId: staleId } = await user.documents.insertOne(
      newDocument({
        status: 'uploading',
        createdAt: old,
        storage: { provider: 'gridfs', fileId: fileOld._id },
      }),
    );
    const { insertedId: freshId } = await user.documents.insertOne(
      newDocument({ status: 'uploading' }),
    );
    const { insertedId: doneId } = await user.documents.insertOne(
      newDocument({ status: 'queued', createdAt: old }),
    );
    const orphan = await newFile(10);
    await t.db
      .collection(`${DOCUMENT_FILES_BUCKET}.files`)
      .updateOne({ _id: orphan._id }, { $set: { uploadDate: old } });

    const result = await removeAbandonedUploads(t.db);
    expect(result.documents).toBeGreaterThanOrEqual(1);
    expect(result.files).toBeGreaterThanOrEqual(1);
    const docs = collection(t.db, 'documents');
    expect(await docs.findOne({ _id: staleId })).toBeNull();
    expect(await docs.findOne({ _id: freshId })).not.toBeNull();
    expect(await docs.findOne({ _id: doneId })).not.toBeNull();
    expect(await getFile(t.db, fileOld._id)).toBeNull();
    expect(await getFile(t.db, orphan._id)).toBeNull();
    expect(
      await t.db
        .collection(`${DOCUMENT_FILES_BUCKET}.chunks`)
        .countDocuments({ files_id: fileOld._id }),
    ).toBe(0);
  });
});

describe('versions', () => {
  it('stores small text inline and large text in segments, both encrypted', async () => {
    const { INLINE_CONTENT_MAX_BYTES, readVersionText, saveVersion, deleteVersion } =
      await import('./versions');
    const key = newKey();
    const scope = forUser(t.db, new ObjectId());
    const documentId = new ObjectId();

    const small = {
      _id: new ObjectId(),
      documentId,
      versionNo: 1,
      source: 'extraction' as const,
      content: '# Secret plan\n',
    };
    await saveVersion(t.db, scope, key, small);
    const smallRow = must(await scope.documentVersions.findOne({ _id: small._id }));
    expect(smallRow.contentFileId).toBeNull();
    expect(JSON.stringify(smallRow)).not.toContain('Secret plan');
    expect(await readVersionText(t.db, smallRow, key)).toBe(small.content);

    const bigText = 'é'.repeat(INLINE_CONTENT_MAX_BYTES / 2 + 10);
    const big = {
      _id: new ObjectId(),
      documentId,
      versionNo: 2,
      source: 'extraction' as const,
      content: bigText,
    };
    await saveVersion(t.db, scope, key, big);
    const bigRow = must(await scope.documentVersions.findOne({ _id: big._id }));
    expect(bigRow.contentEnc).toBeNull();
    expect(bigRow.sizeBytes).toBe(Buffer.byteLength(bigText));
    expect(await readVersionText(t.db, bigRow, key)).toBe(bigText);
    await expect(readVersionText(t.db, bigRow, newKey())).rejects.toBeInstanceOf(DecryptionError);

    await deleteVersion(t.db, scope, bigRow);
    expect(await getFile(t.db, must(bigRow.contentFileId))).toBeNull();
  });
});
