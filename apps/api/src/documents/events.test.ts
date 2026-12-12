import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { collection, ObjectId } from '@sealdoc/db';
import { must } from '@sealdoc/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, signedInAgent, startHarness, WEB_ORIGIN, type Harness } from '../test/harness';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

type Agent = Awaited<ReturnType<typeof signedInAgent>>;

async function uploadText(a: Agent, text = 'hello world\n') {
  const data = Buffer.from(text);
  const created = await a.agent
    .post('/uploads')
    .set('Origin', WEB_ORIGIN)
    .set('X-CSRF-Token', a.csrf)
    .send({ fileName: 'note.txt', sizeBytes: data.length })
    .expect(201);
  const id = created.body.uploadId as string;
  await a.agent
    .put(`/uploads/${id}/parts/0`)
    .set('Origin', WEB_ORIGIN)
    .set('X-CSRF-Token', a.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-Part-SHA256', createHash('sha256').update(data).digest('hex'))
    .send(data)
    .expect(204);
  await a.agent
    .post(`/uploads/${id}/complete`)
    .set('Origin', WEB_ORIGIN)
    .set('X-CSRF-Token', a.csrf)
    .send({ sha256: createHash('sha256').update(data).digest('hex') })
    .expect(200);
  return id;
}

const setDoc = (id: string, set: Record<string, unknown>) =>
  collection(h.t.db, 'documents').updateOne({ _id: new ObjectId(id) }, { $set: set });

function events(body: string) {
  return body
    .split('\n\n')
    .filter((block) => block.startsWith('event: status'))
    .map(
      (block) =>
        JSON.parse(block.split('\ndata: ')[1] ?? '{}') as {
          status: string;
          processing: { progress: number };
        },
    );
}

describe('processing status events', () => {
  it('streams the current state and each change, and ends when the document is ready', async () => {
    const email = `sse.${Date.now()}@example.com`;
    const reg = await request(h.app)
      .post('/auth/register')
      .set('Origin', WEB_ORIGIN)
      .send({ email, password: PASSWORD })
      .expect(201);
    const cookie = (reg.headers['set-cookie'] as unknown as string[])
      .map((c) => c.split(';')[0])
      .join('; ');
    const a = { agent: request.agent(h.app), csrf: reg.body.csrfToken as string };
    a.agent.set('Cookie', cookie);
    const id = await uploadText(a as Agent);

    const server = h.app.listen(0);
    const { port } = server.address() as AddressInfo;
    const body = await new Promise<{ status: number; type: string; text: string }>(
      (resolve, reject) => {
        const req = http.get(
          { port, path: `/documents/${id}/events`, headers: { cookie } },
          (res) => {
            let text = '';
            let changed = false;
            res.on('data', (chunk: Buffer) => {
              text += chunk.toString();
              // Change the document only once the stream is open and has sent the current state.
              if (!changed && text.includes('event: status')) {
                changed = true;
                void (async () => {
                  await setDoc(id, {
                    status: 'processing',
                    'processing.stage': 'extract',
                    'processing.progress': 50,
                  });
                  await setDoc(id, {
                    status: 'ready',
                    'processing.stage': null,
                    'processing.progress': 100,
                  });
                })();
              }
            });
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                type: String(res.headers['content-type']),
                text,
              }),
            );
          },
        );
        req.on('error', reject);
      },
    );
    server.close();
    expect(body.status).toBe(200);
    expect(body.type).toContain('text/event-stream');
    const seen = events(body.text);
    expect(seen.map((e) => e.status)).toEqual(['queued', 'processing', 'ready']);
    expect(seen[1]?.processing.progress).toBe(50);
    expect(body.text).not.toContain('note');
  });

  it('ends at once for a finished document, and hides other users’ documents', async () => {
    const a = await signedInAgent(h.app);
    const other = await signedInAgent(h.app);
    const id = await uploadText(a);
    await setDoc(id, { status: 'ready' });
    const res = await a.agent.get(`/documents/${id}/events`).expect(200);
    expect(events(res.text).map((e) => e.status)).toEqual(['ready']);
    await other.agent.get(`/documents/${id}/events`).expect(404);
  });
});

describe('retry', () => {
  it('queues a failed document again, and only a failed one', async () => {
    const a = await signedInAgent(h.app);
    const id = await uploadText(a, 'retry me\n');
    const post = () =>
      a.agent.post(`/documents/${id}/retry`).set('Origin', WEB_ORIGIN).set('X-CSRF-Token', a.csrf);
    expect((await post().expect(409)).body.error).toBe('not_failed');

    await setDoc(id, {
      status: 'failed',
      'processing.error': 'processing_failed',
      'processing.attempts': 3,
    });
    const before = h.jobs.jobs.length;
    const res = await post().expect(200);
    expect(res.body.document).toMatchObject({ status: 'queued', processing: { error: null } });
    expect(h.jobs.jobs.length).toBe(before + 1);
    const doc = await collection(h.t.db, 'documents').findOne({ _id: new ObjectId(id) });
    expect(doc?.processing.attempts).toBe(0);
  });

  it('marks the document failed when the queue is down, so it can be retried', async () => {
    const a = await signedInAgent(h.app);
    const original = h.ctx.jobs;
    h.ctx.jobs = { enqueue: () => Promise.reject(new Error('queue down')) };
    try {
      const id = await uploadText(a, 'queue down\n');
      const doc = await collection(h.t.db, 'documents').findOne({ _id: new ObjectId(id) });
      expect(doc?.status).toBe('failed');
      expect(doc?.processing.error).toBe('queue_unavailable');
    } finally {
      h.ctx.jobs = original;
    }
  });
});

describe('content', () => {
  it('returns the current version as Markdown, and 409 before processing finishes', async () => {
    const { saveVersion } = await import('@sealdoc/storage');
    const { forUser } = await import('@sealdoc/db');
    const { keysFor, documentKey } = await import('./keys');
    const a = await signedInAgent(h.app);
    const id = await uploadText(a, 'content please\n');
    expect((await a.agent.get(`/documents/${id}/content`).expect(409)).body.error).toBe(
      'not_ready',
    );

    const userId = new ObjectId(a.userId);
    const doc = await collection(h.t.db, 'documents').findOne({ _id: new ObjectId(id) });
    const dek = documentKey(await keysFor(h.ctx, userId), must(doc));
    const versionId = new ObjectId();
    await saveVersion(h.t.db, forUser(h.t.db, userId), dek, {
      _id: versionId,
      documentId: new ObjectId(id),
      versionNo: 1,
      source: 'extraction',
      content: '<!-- page: 1 -->\n\ncontent please\n',
    });
    await setDoc(id, { status: 'ready', currentVersionId: versionId });

    const res = await a.agent.get(`/documents/${id}/content`).expect(200);
    expect(res.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(res.headers['x-version-no']).toBe('1');
    expect(res.text).toBe('<!-- page: 1 -->\n\ncontent please\n');
    const other = await signedInAgent(h.app);
    await other.agent.get(`/documents/${id}/content`).expect(404);
  });
});
