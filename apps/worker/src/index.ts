import { assertReplicaSet, connectMongo, NotReplicaSetError } from '@sealdoc/db';
import { EnvError, createLogger, loadServerEnv } from '@sealdoc/shared';
import { createApp } from './app';
import { createWorkerContext } from './context';

const bootLog = createLogger('worker');

async function main() {
  const env = loadServerEnv();
  const log = createLogger('worker', env.LOG_LEVEL);
  const mongo = await connectMongo({
    uri: env.MONGODB_URI,
    dbName: env.MONGODB_DB_NAME,
    appName: 'sealdoc-worker',
  });
  await assertReplicaSet(mongo.db);

  const port = env.PORT ?? env.WORKER_PORT;
  const ctx = createWorkerContext(env, mongo, { log });
  // Fail at startup, not on the first job, if the master key cannot be read.
  await ctx.keys.current();
  const server = createApp({ ctx }).listen(port, () => {
    log.info('listening', { port });
  });

  const shutdown = (signal: string) => {
    log.info('shutting down', { signal });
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
