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
