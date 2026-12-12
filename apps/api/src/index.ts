import { assertReplicaSet, connectMongo, ensureIndexes, NotReplicaSetError } from '@sealdoc/db';
import { EnvError, createLogger, loadApiEnv } from '@sealdoc/shared';
import { removeAbandonedUploads } from '@sealdoc/storage';
import { createApp } from './app';
import { ensureAdminFromEnv } from './auth/accounts';
import { createContext } from './context';

const bootLog = createLogger('api');

async function main() {
  const env = loadApiEnv();
  const mongo = await connectMongo({
    uri: env.MONGODB_URI,
    dbName: env.MONGODB_DB_NAME,
    appName: 'sealdoc-api',
  });
  await assertReplicaSet(mongo.db);
  // The API owns the schema: collections, validators and indexes are created before traffic.
  await ensureIndexes(mongo.db);
  const ctx = createContext(env, mongo);
  // Fail at startup, not on the first request, if the master key cannot be read.
  await ctx.keys.current();
  // The administrator from ADMIN_EMAIL / ADMIN_PASSWORD, if set. Never logs the email.
  const admin = await ensureAdminFromEnv(ctx);
  if (admin !== 'skipped') ctx.log.info('admin account from environment', { result: admin });

  const port = env.PORT ?? env.API_PORT;
  const server = createApp({ ctx }).listen(port, () => {
    ctx.log.info('listening', { port });
  });

  // Unfinished uploads older than a day are removed at start and then hourly.
  const sweep = () => {
    removeAbandonedUploads(mongo.db)
      .then((removed) => {
        if (removed.documents + removed.files > 0)
          ctx.log.info('removed abandoned uploads', removed);
      })
      .catch((err: unknown) => {
        ctx.log.warn('upload cleanup failed', {
          type: err instanceof Error ? err.name : typeof err,
        });
      });
  };
  sweep();
  const sweeper = setInterval(sweep, 60 * 60 * 1000);
  sweeper.unref();

  const shutdown = (signal: string) => {
    ctx.log.info('shutting down', { signal });
    clearInterval(sweeper);
    ctx.userKeys.clear();
    server.close(() => {
      void mongo.close().finally(() => process.exit(0));
    });
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  // EnvError lists variable names only; other errors are reduced to their type.
  bootLog.error('failed to start', {
    problems: err instanceof EnvError ? err.problems : undefined,
    reason: err instanceof NotReplicaSetError ? err.message : undefined,
    // Outside production, say what went wrong (for example "connect ECONNREFUSED").
    detail:
      process.env.NODE_ENV !== 'production' &&
      err instanceof Error &&
      !(err instanceof EnvError || err instanceof NotReplicaSetError)
        ? err.message
        : undefined,
    type: err instanceof Error ? err.name : typeof err,
  });
  process.exit(1);
});
