import { AiProviders } from '@sealdoc/ai';
import { KeyCache, keyProviderFromEnv, openUserKey, type KeyProvider } from '@sealdoc/crypto';
import { collection, type MongoConnection, type ObjectId } from '@sealdoc/db';
import { authenticatorFromEnv, type JobAuthenticator } from '@sealdoc/jobs';
import { createLogger, type Logger, type ServerEnv } from '@sealdoc/shared';
import { ingestDocument, type IngestHandler } from './jobs/ingest';

export interface WorkerContext {
  env: ServerEnv;
  mongo: MongoConnection;
  keys: KeyProvider;
  userKeys: KeyCache;
  log: Logger;
  jobAuth: JobAuthenticator;
  /** Embeddings and scanned-page reading. */
  ai: AiProviders;
  /** What an ingest job does. Tests swap it to force failures. */
  ingest: IngestHandler;
}

export function createWorkerContext(
  env: ServerEnv,
  mongo: MongoConnection,
  overrides: Partial<Pick<WorkerContext, 'keys' | 'log' | 'jobAuth' | 'ingest' | 'ai'>> = {},
): WorkerContext {
  return {
    env,
    mongo,
    keys: overrides.keys ?? keyProviderFromEnv(env),
    userKeys: new KeyCache(),
    log: overrides.log ?? createLogger('worker', env.NODE_ENV === 'test' ? 'error' : env.LOG_LEVEL),
    jobAuth: overrides.jobAuth ?? authenticatorFromEnv(env),
    ai: overrides.ai ?? new AiProviders(env),
    ingest: overrides.ingest ?? ingestDocument,
  };
}

/** The document owner's key, unwrapped with the master key and kept in memory briefly. */
export async function userKeyFor(ctx: WorkerContext, userId: ObjectId): Promise<Buffer> {
  return ctx.userKeys.get(userId.toHexString(), async () => {
    const user = await collection(ctx.mongo.db, 'users').findOne(
      { _id: userId },
      { projection: { keys: 1 } },
    );
    if (!user) throw new Error('owner not found');
    return openUserKey(ctx.keys, userId.toHexString(), user.keys);
  });
}
