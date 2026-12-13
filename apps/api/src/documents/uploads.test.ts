import { createHash, randomBytes } from 'node:crypto';
import { DOCUMENT_FILES_BUCKET, collection, ObjectId } from '@sealdoc/db';
import { must } from '@sealdoc/db/testing';
import { MAX_UPLOAD_BYTES, UPLOAD_PART_BYTES } from '@sealdoc/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  makeReady,
  send,
  signedInAgent,
  startHarness,
  uploadText,
  WEB_ORIGIN,
  type Harness,
} from '../test/harness';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

type Agent = Awaited<ReturnType<typeof signedInAgent>>;

function pdfBytes(size: number, marker = 'Confidential patient record'): Buffer {
  const head = Buffer.from(`%PDF-1.7\n% ${marker}\n`);
  const body = Buffer.alloc(size - head.length, ' ');
  Buffer.from(marker).copy(body, Math.min(UPLOAD_PART_BYTES + 5, Math.max(0, body.length - 100)));
  return Buffer.concat([head, body]);
}

function start(a: Agent, fileName: string, sizeBytes: number) {
  return a.agent
    .post('/uploads')
    .set('Origin', WEB_ORIGIN)
    .set('X-CSRF-Token', a.csrf)
    .send({ fileName, sizeBytes });
}

function sendPart(a: Agent, id: string, n: number, data: Buffer, hash = sha(data)) {
  return a.agent
    .put(`/uploads/${id}/parts/${n}`)
    .set('Origin', WEB_ORIGIN)
    .set('X-CSRF-Token', a.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-Part-SHA256', hash)
    .send(data);
}

function complete(a: Agent, id: string, hash: string) {
  return a.agent
    .post(`/uploads/${id}/complete`)
    .set('Origin', WEB_ORIGIN)
    .set('X-CSRF-Token', a.csrf)
    .send({ sha256: hash });
}

/** Uploads a whole file, parts in reverse order to prove order does not matter. */
async function uploadFile(a: Agent, fileName: string, data: Buffer) {
  const created = await start(a, fileName, data.length).expect(201);
  const id = created.body.uploadId as string;
  const parts = created.body.partCount as number;
  for (let n = parts - 1; n >= 0; n -= 1) {
    await sendPart(
      a,
      id,
      n,
      data.subarray(n * UPLOAD_PART_BYTES, (n + 1) * UPLOAD_PART_BYTES),
    ).expect(204);
  }
  const done = await complete(a, id, sha(data)).expect(200);
  return { id, done };
}

async function storedBytes(documentId: string): Promise<Buffer> {
  const doc = must(
    await collection(h.t.db, 'documents').findOne({ _id: new ObjectId(documentId) }),
  );
  const chunks = await h.t.db
    .collection(`${DOCUMENT_FILES_BUCKET}.chunks`)
    .find({ files_id: doc.storage.fileId })
    .sort({ n: 1 })
    .toArray();
  return Buffer.concat(chunks.map((c) => Buffer.from(c.data.buffer)));
}

describe('uploads', () => {
  it('accepts a 100 MB file, stores it unreadably, and downloads it intact', async () => {
    const a = await signedInAgent(h.app);
    const data = pdfBytes(MAX_UPLOAD_BYTES);
    const { id, done } = await uploadFile(a, 'Medical history.pdf', data);
    expect(done.body.document).toMatchObject({
      id,
      title: 'Medical history',
      fileName: 'Medical history.pdf',
      format: 'pdf',
      sizeBytes: MAX_UPLOAD_BYTES,
      status: 'queued',
    });
    expect(h.jobs.jobs).toContainEqual({
      type: 'ingest',
      payload: { documentId: id, userId: a.userId },
      options: { dedupeKey: `ingest-${id}-upload` },
    });

    const raw = await storedBytes(id);
    expect(raw.length).toBeGreaterThan(MAX_UPLOAD_BYTES);
    expect(raw.includes(Buffer.from('Confidential patient record'))).toBe(false);
    expect(raw.includes(Buffer.from('%PDF-1.7'))).toBe(false);
    // Names are encrypted too.
    const row = must(await collection(h.t.db, 'documents').findOne({ _id: new ObjectId(id) }));
    expect(JSON.stringify(row)).not.toContain('Medical history');

    const down = await a.agent
      .get(`/documents/${id}/download`)
      .buffer(true)
      .parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      })
      .expect(200);
    expect(down.headers['content-disposition']).toContain("filename*=UTF-8''Medical%20history.pdf");
    expect(down.headers['cache-control']).toBe('no-store');
    expect(sha(down.body as Buffer)).toBe(sha(data));
  }, 180_000);

  it('refuses a file over 100 MB before anything is stored', async () => {
    const a = await signedInAgent(h.app);
    const res = await start(a, 'big.pdf', MAX_UPLOAD_BYTES + 1).expect(413);
    expect(res.body).toMatchObject({ error: 'too_large', maxBytes: MAX_UPLOAD_BYTES });
    const res101 = await start(a, 'big.pdf', 101 * 1024 * 1024).expect(413);
    expect(res101.body.error).toBe('too_large');
    expect(
      await collection(h.t.db, 'documents').countDocuments({ userId: new ObjectId(a.userId) }),
    ).toBe(0);
  });

  it('refuses unsupported formats and unsafe names', async () => {
    const a = await signedInAgent(h.app);
    expect((await start(a, 'tool.exe', 10).expect(415)).body.error).toBe('unsupported_format');
    expect((await start(a, 'macro.docm', 10).expect(415)).body.error).toBe('unsupported_format');
    expect((await start(a, 'bad\u0000name.pdf', 10).expect(400)).body.error).toBe(
      'invalid_file_name',
    );
    const ok = await start(a, 'C:\\Users\\me\\report.pdf', 10).expect(201);
    const doc = await a.agent.get(`/uploads/${ok.body.uploadId}`).expect(200);
    expect(doc.body.partCount).toBe(1);
  });

  it('checks the file bytes against the format and drops a mismatched upload', async () => {
    const a = await signedInAgent(h.app);
    const fake = Buffer.from('MZ\x90\x00 this is not a pdf');
    const { body } = await start(a, 'report.pdf', fake.length).expect(201);
    const res = await sendPart(a, body.uploadId, 0, fake).expect(415);
    expect(res.body.error).toBe('content_mismatch');
    await a.agent.get(`/uploads/${body.uploadId}`).expect(404);
  });

  it('refuses text that is not UTF-8', async () => {
    const a = await signedInAgent(h.app);
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    const { body } = await start(a, 'notes.txt', latin1.length).expect(201);
    await sendPart(a, body.uploadId, 0, latin1).expect(204);
    expect((await complete(a, body.uploadId, sha(latin1)).expect(415)).body.error).toBe(
      'content_mismatch',
    );
  });

  it('checks each part: size, checksum, number, and CSRF', async () => {
    const a = await signedInAgent(h.app);
    const data = pdfBytes(UPLOAD_PART_BYTES + 10);
    const { body } = await start(a, 'two.pdf', data.length).expect(201);
    const id = body.uploadId as string;
    const first = data.subarray(0, UPLOAD_PART_BYTES);
    expect((await sendPart(a, id, 0, first.subarray(1)).expect(400)).body.error).toBe(
      'part_size_mismatch',
    );
    expect((await sendPart(a, id, 0, first, sha(Buffer.from('x'))).expect(400)).body.error).toBe(
      'part_checksum_mismatch',
    );
    expect((await sendPart(a, id, 2, Buffer.alloc(1)).expect(400)).body.error).toBe('invalid_part');
    await a.agent
      .put(`/uploads/${id}/parts/0`)
      .set('Origin', WEB_ORIGIN)
      .set('X-Part-SHA256', sha(first))
      .set('Content-Type', 'application/octet-stream')
      .send(first)
      .expect(403);

    await sendPart(a, id, 1, data.subarray(UPLOAD_PART_BYTES)).expect(204);
    expect((await a.agent.get(`/uploads/${id}`).expect(200)).body.receivedParts).toEqual([1]);
    const missing = await complete(a, id, sha(data)).expect(409);
    expect(missing.body).toMatchObject({ error: 'parts_missing', missingParts: [0] });

    await sendPart(a, id, 0, first).expect(204);
    expect((await complete(a, id, sha(Buffer.from('other'))).expect(400)).body.error).toBe(
      'checksum_mismatch',
    );
    await complete(a, id, sha(data)).expect(200);
    expect((await complete(a, id, sha(data)).expect(409)).body.error).toBe('upload_finished');
  });

  it("keeps every user's uploads and documents private", async () => {
    const owner = await signedInAgent(h.app);
    const other = await signedInAgent(h.app);
    const data = Buffer.from('hello, private world\n');
    const { body } = await start(owner, 'secret.txt', data.length).expect(201);
    const id = body.uploadId as string;
    await sendPart(other, id, 0, data).expect(404);
    await sendPart(owner, id, 0, data).expect(204);
    await complete(other, id, sha(data)).expect(404);
    await complete(owner, id, sha(data)).expect(200);
    await other.agent.get(`/documents/${id}`).expect(404);
    await other.agent.get(`/documents/${id}/download`).expect(404);
    expect((await other.agent.get('/documents').expect(200)).body.documents).toEqual([]);
  });

  it('lists finished documents only, flags duplicates, and can cancel an upload', async () => {
    const a = await signedInAgent(h.app);
    const data = Buffer.from('name,amount\nAda,10\n');
    const first = await uploadFile(a, 'ledger.csv', data);
    expect(first.done.body.duplicateOf).toBeNull();
    const second = await uploadFile(a, 'ledger copy.csv', data);
    expect(second.done.body.duplicateOf).toBe(first.id);

    const pending = await start(a, 'pending.md', 5).expect(201);
    const list = await a.agent.get('/documents').expect(200);
    expect(list.body.documents.map((d: { title: string }) => d.title).sort()).toEqual([
      'ledger',
      'ledger copy',
    ]);
    await a.agent
      .delete(`/uploads/${pending.body.uploadId}`)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', a.csrf)
      .expect(204);
    await a.agent.get(`/uploads/${pending.body.uploadId}`).expect(404);
  });

  it('limits how many uploads one user can have open', async () => {
    const a = await signedInAgent(h.app);
    for (let i = 0; i < 3; i += 1) await start(a, `f${i}.txt`, 4).expect(201);
    expect((await start(a, 'f4.txt', 4).expect(429)).body.error).toBe('too_many_uploads');
  });

  it('accepts a text file split across parts with a multi-byte character on the boundary', async () => {
    const a = await signedInAgent(h.app);
    const filler = Buffer.alloc(UPLOAD_PART_BYTES - 1, 'a');
    const data = Buffer.concat([filler, Buffer.from('é and more\n')]);
    const { id, done } = await uploadFile(a, 'long.txt', data);
    expect(done.body.document.status).toBe('queued');
    expect((await storedBytes(id)).includes(Buffer.from('é and more'))).toBe(false);
  });

  it('rejects random bytes claiming to be an Office file', async () => {
    const a = await signedInAgent(h.app);
    const junk = randomBytes(64);
    junk[0] = 0x00;
    const { body } = await start(a, 'deck.pptx', junk.length).expect(201);
    await sendPart(a, body.uploadId, 0, junk).expect(415);
  });
});

describe('a newer file for an existing document', () => {
  it('is hidden from the library, one at a time, only for your own ready documents', async () => {
    const a = await signedInAgent(h.app);
    const id = await uploadText(a, 'Rent is 1,000 pounds.\n', 'lease.txt');
    // Not processed yet: no new version can be uploaded for it.
    await send(a, 'post', '/uploads')
      .send({ fileName: 'lease.txt', sizeBytes: 10, replacesId: id })
      .expect(409);
    await makeReady(h, a.userId, id, 'Rent is 1,000 pounds.');

    const newer = await uploadText(a, 'Rent is 1,250 pounds.\n', 'lease-2027.txt', id);
    const row = must(await collection(h.t.db, 'documents').findOne({ _id: new ObjectId(newer) }));
    expect(row.replaces?.toHexString()).toBe(id);
    const list = (await a.agent.get('/documents').expect(200)).body.documents as { id: string }[];
    expect(list.map((d) => d.id)).toEqual([id]);

    // Only one at a time.
    const again = await send(a, 'post', '/uploads')
      .send({ fileName: 'lease-3.txt', sizeBytes: 10, replacesId: id })
      .expect(409);
    expect(again.body.error).toBe('new_version_in_progress');

    // Never for someone else's document.
    const b = await signedInAgent(h.app);
    await send(b, 'post', '/uploads')
      .send({ fileName: 'x.txt', sizeBytes: 10, replacesId: id })
      .expect(404);

    // Deleting the document takes the pending newer file with it.
    await send(a, 'delete', `/documents/${id}`).expect(200);
    const gone = must(await collection(h.t.db, 'documents').findOne({ _id: new ObjectId(newer) }));
    expect(gone.deletedAt).toBeInstanceOf(Date);
  });
});
