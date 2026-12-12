import {
  createDocumentKey,
  createUserKey,
  EXAMPLE_MASTER_KEY,
  EnvKeyProvider,
} from '@sealdoc/crypto';
import { collection, forUser, ObjectId, type UserDoc } from '@sealdoc/db';
import { must, newDocument } from '@sealdoc/db/testing';
import { officeZip, sampleDocx, samplePdf, samplePptx, sampleXlsx } from '@sealdoc/ingest/samples';
import { RETRY_HEADER, SECRET_HEADER } from '@sealdoc/jobs';
import {
  createEncryptedFile,
  getFile,
  markComplete,
  openChunk,
  readVersionText,
  writeSegments,
} from '@sealdoc/storage';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractInSandbox } from '../extract/sandbox';
import { startWorkerHarness, WORKER_SECRET, type WorkerHarness } from '../test/harness';

let h: WorkerHarness;
beforeAll(async () => {
  h = await startWorkerHarness();
});
afterAll(async () => {
  await h.stop();
});

async function newUser() {
  const userId = new ObjectId();
  const { key, stored } = await createUserKey(
    new EnvKeyProvider(EXAMPLE_MASTER_KEY),
    userId.toHexString(),
  );
  await collection(h.t.db, 'users').insertOne({
    _id: userId,
    email: `${userId.toHexString()}@example.com`,
    keys: stored,
  } as unknown as UserDoc);
  return { userId, userKey: key };
}

/** Stores a file the way a finished upload does, and returns the queued document's id. */
async function uploaded(
  format: 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'txt' | 'md' | 'csv',
  bytes: Uint8Array,
) {
  const { userId, userKey } = await newUser();
  const documentId = new ObjectId();
  const { dek, wrappedDek } = createDocumentKey(userKey, documentId.toHexString());
  const fileId = await createEncryptedFile(h.t.db, {
    userId,
    objectId: documentId.toHexString(),
    plaintextSize: bytes.length,
  });
  await writeSegments(h.t.db, must(await getFile(h.t.db, fileId)), dek, 0, Buffer.from(bytes));
  await markComplete(h.t.db, fileId);
  await forUser(h.t.db, userId).documents.insertOne(
    newDocument({
      _id: documentId,
      format,
      sizeBytes: bytes.length,
      status: 'queued',
      encryption: { wrappedDek, alg: 'AES-256-GCM', segmentBytes: 1024 * 1024, keyVersion: 1 },
      storage: { provider: 'gridfs', fileId },
    }),
  );
  return { userId, documentId, dek };
}

function runJob(userId: ObjectId, documentId: ObjectId, retry = 0) {
  return request(h.app)
    .post('/jobs/ingest')
    .set(SECRET_HEADER, WORKER_SECRET)
    .set(RETRY_HEADER, String(retry))
    .send({ documentId: documentId.toHexString(), userId: userId.toHexString() });
}

async function versionText(userId: ObjectId, documentId: ObjectId, dek: Buffer) {
  const doc = must(await collection(h.t.db, 'documents').findOne({ _id: documentId }));
  const version = must(
    await forUser(h.t.db, userId).documentVersions.findOne({ _id: must(doc.currentVersionId) }),
  );
  expect(version).toMatchObject({ versionNo: 1, source: 'extraction' });
  return { doc, version, text: await readVersionText(h.t.db, version, dek) };
}

describe('ingest', () => {
  const cases: [
    string,
    () => Promise<Uint8Array>,
    'pdf' | 'docx' | 'xlsx' | 'pptx' | 'txt' | 'md' | 'csv',
    string[],
  ][] = [
    ['PDF', samplePdf, 'pdf', ['<!-- page: 2 -->', 'Revenue grew 12 percent.']],
    ['DOCX', sampleDocx, 'docx', ['# Tenancy Agreement', '| Deposit | 1,200 |']],
    ['XLSX', sampleXlsx, 'xlsx', ['## Sales', '| North | 10 | 20 | 30 |']],
    ['PPTX', samplePptx, 'pptx', ['## Launch Plan', '> Notes: Mention the budget']],
    ['TXT', () => Promise.resolve(Buffer.from('plain words\n')), 'txt', ['plain words']],
    ['MD', () => Promise.resolve(Buffer.from('# Heading\n')), 'md', ['# Heading']],
    ['CSV', () => Promise.resolve(Buffer.from('a,b\n1,2\n')), 'csv', ['| a | b |']],
  ];

  for (const [name, make, format, expected] of cases) {
    it(`${name}: builds version 1, encrypted, and marks the document ready`, async () => {
      const { userId, documentId, dek } = await uploaded(format, await make());
      const res = await runJob(userId, documentId).expect(200);
      expect(res.body.outcome).toBe('done');
      const { doc, version, text } = await versionText(userId, documentId, dek);
      expect(doc.status).toBe('ready');
      for (const part of expected) expect(text).toContain(part);
      // The stored record holds ciphertext only.
      expect(JSON.stringify(version)).not.toContain(must(expected.at(-1)));
      if (format === 'pdf') {
        expect(doc.pageCount).toBe(3);
        expect(doc.processing.ocrPages).toBe(1);
        // The scanned page was read by the (fake) vision model and filed under its marker.
        expect(text).toMatch(/<!-- page: 3 -->\s+Text read from a scanned page\./);
      }
      // Chunks cover the whole text and are stored encrypted, embeddings included.
      const chunks = await collection(h.t.db, 'documentChunks')
        .find({ documentId, versionId: version._id })
        .toArray();
      expect(chunks.length).toBeGreaterThan(0);
      for (const c of chunks) {
        expect(c.embeddingEnc).not.toBeNull();
        expect(c.embeddingModel).toBe('fake-embedding');
        // Single letters and digits are not indexed, so the tiny CSV has no tokens.
        if (format !== 'csv') expect(c.blindIndex.length).toBeGreaterThan(0);
      }
      const open = chunks.map((c) => openChunk(dek, c));
      const joined = open.map((c) => c.text).join('\n');
      for (const part of expected) if (!part.startsWith('<!--')) expect(joined).toContain(part);
      expect(open[0]?.embedding?.length).toBe(256);
      expect(JSON.stringify(chunks)).not.toContain(must(expected.at(-1)));
    });
  }

  it('fails at once, with a reason, for a macro-enabled file', async () => {
    const docm = officeZip('application/vnd.ms-word.document.macroEnabled.main+xml');
    const { userId, documentId } = await uploaded('docx', docm);
    expect((await runJob(userId, documentId).expect(200)).body.outcome).toBe('failed');
    const doc = must(await collection(h.t.db, 'documents').findOne({ _id: documentId }));
    expect(doc).toMatchObject({ status: 'failed', processing: { error: 'macros_not_allowed' } });
  });

  it('replaces version 1 left by an attempt that failed later', async () => {
    const { userId, documentId, dek } = await uploaded('txt', Buffer.from('second try\n'));
    await forUser(h.t.db, userId).documentVersions.insertOne({
      documentId,
      versionNo: 1,
      contentEnc: null,
      contentFileId: null,
      sizeBytes: 0,
      source: 'extraction',
      fromMessageId: null,
      createdAt: new Date(),
    });
    await runJob(userId, documentId).expect(200);
    expect((await versionText(userId, documentId, dek)).text).toContain('second try');
    expect(await forUser(h.t.db, userId).documentVersions.countDocuments({ documentId })).toBe(1);
  });
});

describe('sandbox', () => {
  it('stops extraction that runs too long', async () => {
    await expect(
      extractInSandbox('pdf', await samplePdf(), { timeoutMs: 1, maxMemoryMb: 256 }),
    ).rejects.toMatchObject({ code: 'extraction_timeout' });
  });

  it('runs without the process environment', async () => {
    const out = await extractInSandbox('txt', Buffer.from('ok\n'));
    expect(out.markdown).toContain('ok');
  });
});
