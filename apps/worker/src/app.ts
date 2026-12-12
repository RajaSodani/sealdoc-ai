import { pingDb, type Db } from '@sealdoc/db';
import { healthResponse } from '@sealdoc/shared';
import express, { type Express } from 'express';
import helmet from 'helmet';

const VERSION = process.env.npm_package_version ?? '0.0.0';

export interface AppDeps {
  /** Omitted in tests that do not need a database. */
  db?: Db;
}

/** Worker: receives Cloud Tasks jobs for extraction, OCR, embedding and purge. */
export function createApp({ db }: AppDeps = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));

  // Liveness: the process is up.
  app.get('/health', (_req, res) => {
    res.json(healthResponse('worker', VERSION));
  });

  // Readiness: the process can reach MongoDB. Cloud Run sends traffic only when this is 200.
  app.get('/ready', async (_req, res) => {
    const ok = db ? await pingDb(db) : false;
    res.status(ok ? 200 : 503).json({ status: ok ? 'ready' : 'unavailable' });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  return app;
}
