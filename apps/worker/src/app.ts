import { pingDb, type Db } from '@sealdoc/db';
import { healthResponse } from '@sealdoc/shared';
import express, { type ErrorRequestHandler, type Express } from 'express';
import helmet from 'helmet';
import type { WorkerContext } from './context';
import { jobRoutes } from './jobs/routes';

const VERSION = process.env.npm_package_version ?? '0.0.0';

export interface AppDeps {
  /** Omitted in tests that only check health. */
  ctx?: WorkerContext;
  /** Database for readiness when no full context is given. */
  db?: Db;
}

/** Worker: receives Cloud Tasks jobs for extraction, OCR, embedding and purge. */
export function createApp({ ctx, db = ctx?.mongo.db }: AppDeps = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  // Job payloads are a few ids.
  app.use(express.json({ limit: '16kb' }));

  // Liveness: the process is up.
  app.get('/health', (_req, res) => {
    res.json(healthResponse('worker', VERSION));
  });

  // Readiness: the process can reach MongoDB. Cloud Run sends traffic only when this is 200.
  app.get('/ready', async (_req, res) => {
    const ok = db ? await pingDb(db) : false;
    res.status(ok ? 200 : 503).json({ status: ok ? 'ready' : 'unavailable' });
  });

  if (ctx) app.use('/jobs', jobRoutes(ctx));

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  app.use(((err, _req, res, _next) => {
    // Unexpected failure: 500 makes the queue retry. Type only: messages can quote data.
    ctx?.log.error('unhandled error', {
      type: err instanceof Error ? err.name : typeof err,
      detail: ctx.env.NODE_ENV === 'development' && err instanceof Error ? err.message : undefined,
    });
    res.status(500).json({ error: 'internal' });
  }) as ErrorRequestHandler);

  return app;
}
