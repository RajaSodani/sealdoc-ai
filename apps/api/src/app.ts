import { pingDb, type Db } from '@sealdoc/db';
import { healthResponse } from '@sealdoc/shared';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { adminRoutes } from './admin/routes';
import { isWebOrigin, originCheck } from './auth/middleware';
import { authRoutes } from './auth/routes';
import type { AppContext } from './context';
import { errorHandler, notFound, requestLog } from './http/errors';
import { modelRoutes } from './credits/routes';
import { libraryRoutes } from './library/routes';
import { chatRoutes } from './chat/routes';
import { versionRoutes } from './documents/versions';
import { meRoutes } from './me/routes';
import { documentRoutes, uploadRoutes } from './documents/routes';

const VERSION = process.env.npm_package_version ?? '0.0.0';

export interface AppDeps {
  /** Omitted in tests that only check health. */
  ctx?: AppContext;
  /** Database for readiness when no full context is given. */
  db?: Db;
}

/** API: auth, uploads, documents, chat and admin routes. */
export function createApp({ ctx, db = ctx?.mongo.db }: AppDeps = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  if (ctx?.env.TRUST_PROXY) app.set('trust proxy', ctx.env.TRUST_PROXY);
  if (ctx) app.use(requestLog(ctx.log));
  app.use(
    helmet({
      // JSON only: nothing here should ever be rendered or framed.
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'same-site' },
      strictTransportSecurity: { maxAge: 63_072_000, includeSubDomains: true, preload: true },
    }),
  );

  app.get('/health', (_req, res) => {
    res.json(healthResponse('api', VERSION));
  });

  app.get('/ready', async (_req, res) => {
    const ok = db ? await pingDb(db) : false;
    res.status(ok ? 200 : 503).json({ status: ok ? 'ready' : 'unavailable' });
  });

  if (ctx) {
    app.use(
      cors({
        // Only the web app's origins get CORS headers; every other origin gets none.
        origin: (origin, done) => {
          done(null, origin !== undefined && isWebOrigin(ctx, origin));
        },
        credentials: true,
        allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Part-SHA256', 'If-Match'],
        exposedHeaders: ['X-Version-Id', 'X-Version-No'],
        maxAge: 600,
      }),
    );
    app.use(cookieParser());
    app.use(originCheck(ctx));
    app.use(express.json({ limit: '1mb' }));
    app.use('/auth', authRoutes(ctx));
    app.use('/me', meRoutes(ctx));
    app.use('/admin', adminRoutes(ctx));
    app.use('/models', modelRoutes(ctx));
    app.use('/library', libraryRoutes(ctx));
    app.use('/uploads', uploadRoutes(ctx));
    app.use('/documents', documentRoutes(ctx));
    app.use('/documents', versionRoutes(ctx));
    app.use('/conversations', chatRoutes(ctx));
  }

  app.use(notFound);
  app.use(errorHandler(ctx?.log, ctx?.env.NODE_ENV === 'development'));
  return app;
}
