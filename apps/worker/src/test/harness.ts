import { EXAMPLE_MASTER_KEY, EnvKeyProvider } from '@sealdoc/crypto';
import { startTestDb, type TestDb } from '@sealdoc/db/testing';
import { SecretAuthenticator } from '@sealdoc/jobs';
import { loadServerEnv } from '@sealdoc/shared';
import type { Express } from 'express';
import { createApp } from '../app';
import { createWorkerContext, type WorkerContext } from '../context';

export const WORKER_SECRET = 'worker-test-secret-worker-test-secret';

export interface WorkerHarness {
  t: TestDb;
  ctx: WorkerContext;
  app: Express;
  stop: () => Promise<void>;
}

export async function startWorkerHarness(
  overrides: Partial<Pick<WorkerContext, 'ingest'>> = {},
): Promise<WorkerHarness> {
  const t = await startTestDb();
  const env = loadServerEnv({
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://unused',
    MASTER_KEY: EXAMPLE_MASTER_KEY,
    WORKER_SECRET,
  });
  const ctx = createWorkerContext(env, t.conn, {
    keys: new EnvKeyProvider(EXAMPLE_MASTER_KEY),
    jobAuth: new SecretAuthenticator(WORKER_SECRET),
    ...overrides,
  });
  return { t, ctx, app: createApp({ ctx }), stop: () => t.stop() };
}
