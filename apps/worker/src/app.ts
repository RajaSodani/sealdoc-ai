import { healthResponse } from '@sealdoc/shared';
import express, { type Express } from 'express';
import helmet from 'helmet';

const VERSION = process.env.npm_package_version ?? '0.0.0';

/** Worker: receives Cloud Tasks jobs for extraction, OCR, embedding and purge. */
export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    res.json(healthResponse('worker', VERSION));
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  return app;
}
