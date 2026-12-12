import { connectMongo } from '@sealdoc/db';
import { EnvError, loadServerEnv } from '@sealdoc/shared';
import { createApp } from './app';

/* eslint-disable no-console -- structured logging arrives with Cloud Logging in part 6 */

async function main() {
  const env = loadServerEnv();
  const mongo = await connectMongo({
    uri: env.MONGODB_URI,
    dbName: env.MONGODB_DB_NAME,
    appName: 'sealdoc-worker',
  });

  const port = env.PORT ?? env.WORKER_PORT;
  const server = createApp({ db: mongo.db }).listen(port, () => {
    console.log(`@sealdoc/worker listening on http://localhost:${port}`);
  });

  const shutdown = (signal: string) => {
    console.log(`@sealdoc/worker received ${signal}, shutting down`);
    server.close(() => {
      void mongo.close().finally(() => process.exit(0));
    });
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  // EnvError lists variable names only; other errors print without the connection string.
  console.error(
    err instanceof EnvError ? err.message : `@sealdoc/worker failed to start: ${String(err)}`,
  );
  process.exit(1);
});
