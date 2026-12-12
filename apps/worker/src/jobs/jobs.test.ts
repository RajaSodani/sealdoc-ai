import { collection, forUser, ObjectId } from '@sealdoc/db';
import { must, newDocument } from '@sealdoc/db/testing';
import { RETRY_HEADER, SECRET_HEADER } from '@sealdoc/jobs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startWorkerHarness, WORKER_SECRET, type WorkerHarness } from '../test/harness';
import { PermanentJobError } from './errors';
import type { IngestJob } from './runner';

let h: WorkerHarness;
let behaviour: (job: IngestJob) => Promise<void>;
const progressSeen: number[] = [];

beforeAll(async () => {
  h = await startWorkerHarness({
    ingest: async (_ctx, job) => {
      await behaviour(job);
      return { pageCount: 3 };
    },
  });
});
afterAll(async () => {
  await h.stop();
});
beforeEach(() => {
  behaviour = () => Promise.resolve();
  progressSeen.length = 0;
});

async function queuedDocument() {
  const userId = new ObjectId();
  const { insertedId } = await forUser(h.t.db, userId).documents.insertOne(
    newDocument({ status: 'queued' }),
  );
  return { userId: userId.toHexString(), documentId: insertedId.toHexString() };
}

function deliver(payload: object, retry = 0, secret = WORKER_SECRET) {
  return request(h.app)
    .post('/jobs/ingest')
    .set(SECRET_HEADER, secret)
    .set(RETRY_HEADER, String(retry))
    .send(payload);
}

const docOf = async (id: string) =>
  must(await collection(h.t.db, 'documents').findOne({ _id: new ObjectId(id) }));

describe('job endpoint', () => {
  it('refuses deliveries that do not come from the queue', async () => {
    const job = await queuedDocument();
    await deliver(job, 0, 'x'.repeat(WORKER_SECRET.length)).expect(401);
    await request(h.app).post('/jobs/ingest').send(job).expect(401);
    expect((await docOf(job.documentId)).status).toBe('queued');
  });

  it('runs a queued job and reports progress on the document', async () => {
    const job = await queuedDocument();
    behaviour = async (j) => {
      await j.report('extract', 40);
      progressSeen.push((await docOf(job.documentId)).processing.progress);
      await j.report('extract', 80);
      const mid = await docOf(job.documentId);
      progressSeen.push(mid.processing.progress);
      expect(mid.status).toBe('processing');
    };
    const res = await deliver(job).expect(200);
    expect(res.body.outcome).toBe('done');
    expect(progressSeen).toEqual([40, 80]);
    const doc = await docOf(job.documentId);
    expect(doc).toMatchObject({ status: 'ready', pageCount: 3 });
    expect(doc.processing).toMatchObject({ stage: null, progress: 100, error: null, attempts: 1 });
  });

  it('asks for a retry after a failure, then succeeds on the next attempt', async () => {
    const job = await queuedDocument();
    behaviour = () => Promise.reject(new Error('flaky'));
    expect((await deliver(job, 0).expect(503)).body.outcome).toBe('retry');
    const between = await docOf(job.documentId);
    expect(between.status).toBe('queued');
    expect(between.processing.error).toBe('processing_failed');

    behaviour = () => Promise.resolve();
    expect((await deliver(job, 1).expect(200)).body.outcome).toBe('done');
    expect((await docOf(job.documentId)).processing.attempts).toBe(2);
  });

  it('fails for good after the last attempt', async () => {
    const job = await queuedDocument();
    behaviour = () => Promise.reject(new Error('broken'));
    await deliver(job, 0).expect(503);
    await deliver(job, 1).expect(503);
    expect((await deliver(job, 2).expect(200)).body.outcome).toBe('failed');
    const doc = await docOf(job.documentId);
    expect(doc.status).toBe('failed');
    expect(doc.processing.error).toBe('processing_failed');
  });

  it('fails at once on a permanent error, with its code', async () => {
    const job = await queuedDocument();
    behaviour = () => Promise.reject(new PermanentJobError('password_protected'));
    expect((await deliver(job, 0).expect(200)).body.outcome).toBe('failed');
    expect((await docOf(job.documentId)).processing.error).toBe('password_protected');
  });

  it('ignores a duplicate delivery of the same attempt, and a finished document', async () => {
    const job = await queuedDocument();
    let runs = 0;
    behaviour = () => {
      runs += 1;
      return Promise.resolve();
    };
    await deliver(job, 0).expect(200);
    expect((await deliver(job, 0).expect(200)).body.outcome).toBe('skipped');
    expect(runs).toBe(1);
  });

  it("will not touch a document through another user's id", async () => {
    const job = await queuedDocument();
    const res = await deliver({ ...job, userId: new ObjectId().toHexString() }).expect(200);
    expect(res.body.outcome).toBe('skipped');
    expect((await docOf(job.documentId)).status).toBe('queued');
  });

  it('drops malformed payloads without retrying', async () => {
    expect((await deliver({ documentId: 'nope' }).expect(200)).body.outcome).toBe('skipped');
    expect(
      (await deliver({ documentId: 'a'.repeat(24), userId: 'b'.repeat(24), extra: 1 }).expect(200))
        .body.outcome,
    ).toBe('skipped');
  });
});
