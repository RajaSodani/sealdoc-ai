/**
 * Key-recovery drill. Run it against a restored copy of the database with the master key
 * from its backup: it proves that documents can still be opened, without printing any
 * of their content. For each sampled document it unwraps the user key and the document
 * key, decrypts the original file, checks it against the stored content HMAC, and
 * decrypts the current version and every chunk.
 *
 *   MONGODB_URI=... MASTER_KEY=... pnpm --filter @sealdoc/worker drill [sample size]
 *
 * Exit code 0 only if every sampled document opened.
 */
import {
  contentHmac,
  deriveKey,
  keyProviderFromEnv,
  openDocumentKey,
  openUserKey,
  wipe,
} from '@sealdoc/crypto';
import { collection, connectMongo, forUser, type ObjectId } from '@sealdoc/db';
import { loadServerEnv } from '@sealdoc/shared';
import { getFile, loadChunks, plaintextSha256, readVersionText } from '@sealdoc/storage';

const sample = Number(process.argv[2] ?? 20);
const env = loadServerEnv();
const keys = keyProviderFromEnv(env);
const mongo = await connectMongo({
  uri: env.MONGODB_URI,
  dbName: env.MONGODB_DB_NAME,
  appName: 'sealdoc-drill',
});
const db = mongo.db;

const docs = await collection(db, 'documents')
  .aggregate<{ _id: ObjectId }>([
    { $match: { status: 'ready', deletedAt: null } },
    { $sample: { size: sample } },
    { $project: { _id: 1 } },
  ])
  .toArray();

let ok = 0;
const failures: { documentId: string; step: string }[] = [];
for (const { _id } of docs) {
  let step = 'load';
  const doc = await collection(db, 'documents').findOne({ _id });
  if (!doc) continue;
  let userKey: Buffer | null = null;
  let dek: Buffer | null = null;
  try {
    step = 'user key';
    const user = await collection(db, 'users').findOne(
      { _id: doc.userId },
      { projection: { keys: 1 } },
    );
    if (!user) throw new Error('owner missing');
    userKey = await openUserKey(keys, doc.userId.toHexString(), user.keys);
    step = 'document key';
    dek = openDocumentKey(userKey, doc._id.toHexString(), doc.encryption.wrappedDek);
    step = 'original file';
    const file = doc.storage.fileId ? await getFile(db, doc.storage.fileId) : null;
    if (!file) throw new Error('file missing');
    const sha = await plaintextSha256(db, file, dek);
    if (doc.contentHmac) {
      step = 'content check';
      const blind = deriveKey(userKey, 'blind-index');
      const matches = contentHmac(blind, sha) === doc.contentHmac;
      wipe(blind);
      if (!matches) throw new Error('content HMAC mismatch');
    }
    const scope = forUser(db, doc.userId);
    step = 'current version';
    const version = doc.currentVersionId
      ? await scope.documentVersions.findOne({ _id: doc.currentVersionId })
      : null;
    if (!version) throw new Error('version missing');
    await readVersionText(db, version, dek);
    step = 'chunks';
    await loadChunks(scope, dek, doc._id, version._id);
    ok++;
  } catch {
    failures.push({ documentId: doc._id.toHexString(), step });
  } finally {
    if (dek) wipe(dek);
  }
}

// A command-line tool: the report is its output. It holds counts and ids only.
// eslint-disable-next-line no-console
console.log(JSON.stringify({ sampled: docs.length, opened: ok, failures }, null, 2));
await mongo.close();
process.exit(failures.length === 0 && docs.length > 0 ? 0 : 1);
