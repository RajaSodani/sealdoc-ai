import { createHash } from 'node:crypto';
import { EXAMPLE_MASTER_KEY, EnvKeyProvider } from '@sealdoc/crypto';
import { startTestDb, type TestDb } from '@sealdoc/db/testing';
import { MemoryQueue } from '@sealdoc/jobs';
import { loadApiEnv, type ApiEnv } from '@sealdoc/shared';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../app';
import type { CaptchaVerifier } from '../auth/captcha';
import { createContext, type AppContext, type RateLimits } from '../context';

export const WEB_ORIGIN = 'http://localhost:3000';
export const PASSWORD = 'correct horse battery staple';

export interface Harness {
  t: TestDb;
  ctx: AppContext;
  /** Jobs the API queued; nothing runs them in API tests. */
  jobs: MemoryQueue;
  app: Express;
  stop: () => Promise<void>;
}

export async function startHarness(
  opts: {
    env?: Partial<Record<keyof ApiEnv, string>>;
    captcha?: CaptchaVerifier;
    limits?: RateLimits;
  } = {},
): Promise<Harness> {
  const t = await startTestDb();
  const env = loadApiEnv({
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://unused',
    MASTER_KEY: EXAMPLE_MASTER_KEY,
    JWT_SECRET: 'test-secret-test-secret-test-secret-123',
    WEB_ORIGIN,
    SIGNUP_CREDITS: '100',
    WORKER_SECRET: 'api-test-worker-secret-api-test-worker',
    ...opts.env,
  });
  const jobs = new MemoryQueue();
  const ctx = createContext(env, t.conn, {
    keys: new EnvKeyProvider(EXAMPLE_MASTER_KEY),
    jobs,
    ...(opts.captcha ? { captcha: opts.captcha } : {}),
    limits: opts.limits ?? { registerPerHour: 1000, loginPer15Min: 1000 },
  });
  return { t, ctx, jobs, app: createApp({ ctx }), stop: () => t.stop() };
}

let counter = 0;
export function uniqueEmail(prefix = 'user'): string {
  counter += 1;
  return `${prefix}${counter}.${Date.now()}@example.com`;
}

/** A browser-like client: keeps cookies, sends the Origin and the CSRF token it was given. */
export async function signedInAgent(app: Express, email = uniqueEmail()) {
  const agent = request.agent(app);
  const res = await agent
    .post('/auth/register')
    .set('Origin', WEB_ORIGIN)
    .send({ email, password: PASSWORD })
    .expect(201);
  return { agent, email, csrf: res.body.csrfToken as string, userId: res.body.user.id as string };
}

/** The value of a Set-Cookie header, by cookie name. */
export function cookieValue(res: request.Response, name: string): string | undefined {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const line = raw?.find((c) => c.startsWith(`${name}=`));
  return line?.split(';')[0]?.slice(name.length + 1);
}

export type Agent = Awaited<ReturnType<typeof signedInAgent>>;

/** Uploads a small text file through the real upload routes; returns the document id. */
export async function uploadText(
  a: Agent,
  text = 'hello world\n',
  fileName = 'note.txt',
  replacesId?: string,
) {
  const data = Buffer.from(text);
  const sha = createHash('sha256').update(data).digest('hex');
  const created = await a.agent
    .post('/uploads')
    .set('Origin', WEB_ORIGIN)
    .set('X-CSRF-Token', a.csrf)
    .send({ fileName, sizeBytes: data.length, ...(replacesId ? { replacesId } : {}) })
    .expect(201);
  const id = created.body.uploadId as string;
  await a.agent
    .put(`/uploads/${id}/parts/0`)
    .set('Origin', WEB_ORIGIN)
    .set('X-CSRF-Token', a.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-Part-SHA256', sha)
    .send(data)
    .expect(204);
  await a.agent
    .post(`/uploads/${id}/complete`)
    .set('Origin', WEB_ORIGIN)
    .set('X-CSRF-Token', a.csrf)
    .send({ sha256: sha })
    .expect(200);
  return id;
}

/** A request with the Origin and CSRF headers a browser would send. */
export function send(a: Agent, method: 'post' | 'patch' | 'delete' | 'put', path: string) {
  return a.agent[method](path).set('Origin', WEB_ORIGIN).set('X-CSRF-Token', a.csrf);
}

/**
 * Makes an uploaded document ready as the worker would: version 1 holding `markdown`,
 * chunked and embedded with the offline provider.
 */
export async function makeReady(h: Harness, userId: string, documentId: string, markdown: string) {
  const { chunkMarkdown } = await import('@sealdoc/ingest');
  const { replaceChunks, saveVersion } = await import('@sealdoc/storage');
  const { deriveKey, openDocumentKey, openUserKey } = await import('@sealdoc/crypto');
  const { collection, forUser, ObjectId } = await import('@sealdoc/db');
  const uid = new ObjectId(userId);
  const did = new ObjectId(documentId);
  const scope = forUser(h.t.db, uid);
  const user = await collection(h.t.db, 'users').findOne({ _id: uid });
  const doc = await scope.documents.findOne({ _id: did });
  if (!user || !doc) throw new Error('missing user or document');
  const userKey = await openUserKey(h.ctx.keys, userId, user.keys);
  const dek = openDocumentKey(userKey, documentId, doc.encryption.wrappedDek);
  const versionId = new ObjectId();
  await saveVersion(h.t.db, scope, dek, {
    _id: versionId,
    documentId: did,
    versionNo: 1,
    source: 'extraction',
    content: markdown,
  });
  const chunks = chunkMarkdown(markdown);
  const vectors = await h.ctx.ai.embeddings.embed(chunks.map((c) => c.text));
  await replaceChunks(
    scope,
    dek,
    deriveKey(userKey, 'blind-index'),
    { documentId: did, versionId, embeddingModel: h.ctx.ai.embeddings.embeddingModel },
    chunks.map((c, i) => ({ ...c, embedding: vectors[i] ?? null })),
  );
  await scope.documents.updateOne(
    { _id: did },
    { $set: { status: 'ready', currentVersionId: versionId, pageCount: 1 } },
  );
  return versionId.toHexString();
}

/** Parses a server-sent event stream into [event, data] pairs. */
export function sseEvents(body: string): { event: string; data: Record<string, unknown> }[] {
  return body
    .split('\n\n')
    .filter((b) => b.startsWith('event: '))
    .map((b) => {
      const [head, ...rest] = b.split('\n');
      const data = rest.find((l) => l.startsWith('data: '))?.slice(6) ?? '{}';
      return { event: head?.slice(7) ?? '', data: JSON.parse(data) as Record<string, unknown> };
    });
}
