import { GridFSBucket, MongoClient, type Db } from 'mongodb';
import { DOCUMENT_FILES_BUCKET } from './collections';

export interface MongoConnection {
  client: MongoClient;
  db: Db;
  close: () => Promise<void>;
}

export interface ConnectOptions {
  uri: string;
  dbName: string;
  /** Shown in MongoDB logs and Atlas metrics, e.g. 'sealdoc-api'. */
  appName: string;
}

export async function connectMongo({
  uri,
  dbName,
  appName,
}: ConnectOptions): Promise<MongoConnection> {
  const client = new MongoClient(uri, {
    appName,
    retryWrites: true,
    // Fail fast at startup instead of hanging when the database is unreachable.
    serverSelectionTimeoutMS: 10_000,
    maxPoolSize: 20,
  });
  await client.connect();
  const db = client.db(dbName);
  await db.command({ ping: 1 });
  return { client, db, close: () => client.close() };
}

/** Readiness probe: true when the database answers a ping. */
export async function pingDb(db: Db): Promise<boolean> {
  try {
    await db.command({ ping: 1 });
    return true;
  } catch {
    return false;
  }
}

/** GridFS bucket for encrypted original files (written in 1 MB segments). */
export function documentFilesBucket(db: Db): GridFSBucket {
  return new GridFSBucket(db, {
    bucketName: DOCUMENT_FILES_BUCKET,
    chunkSizeBytes: 1024 * 1024,
  });
}

/** Thrown at startup when MongoDB cannot run transactions or change streams. */
export class NotReplicaSetError extends Error {
  constructor() {
    super(
      'MongoDB is not a replica set, so transactions and live updates cannot work. ' +
        'Locally, stop any other MongoDB on port 27017 and run `pnpm db:up`; ' +
        'MONGODB_URI must include replicaSet=rs0 (see .env.example).',
    );
    this.name = 'NotReplicaSetError';
  }
}

/** Refuses a standalone server: sign-up uses transactions and progress uses change streams. */
export async function assertReplicaSet(db: Db): Promise<void> {
  const hello = (await db.admin().command({ hello: 1 })) as { setName?: string; msg?: string };
  // Atlas and replica sets report setName; mongos (sharded) reports msg 'isdbgrid'.
  if (!hello.setName && hello.msg !== 'isdbgrid') throw new NotReplicaSetError();
}
