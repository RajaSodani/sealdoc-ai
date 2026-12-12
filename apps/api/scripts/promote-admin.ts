/**
 * Gives an existing account the admin role (or takes it away).
 *   pnpm --filter @sealdoc/api admin:promote someone@example.com
 *   pnpm --filter @sealdoc/api admin:promote someone@example.com --demote
 * Uses MONGODB_URI and MONGODB_DB_NAME from the environment (.env in development).
 */
import { collection, connectMongo, ObjectId } from '@sealdoc/db';

/* eslint-disable no-console */

const [email, flag] = process.argv.slice(2);
if (!email) {
  console.error('usage: admin:promote <email> [--demote]');
  process.exit(1);
}
const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGODB_URI is required');
  process.exit(1);
}

const role = flag === '--demote' ? 'user' : 'admin';
const mongo = await connectMongo({
  uri,
  dbName: process.env.MONGODB_DB_NAME ?? 'sealdoc',
  appName: 'sealdoc-cli',
});
try {
  const user = await collection(mongo.db, 'users').findOneAndUpdate(
    { email: email.trim().toLowerCase() },
    { $set: { role, updatedAt: new Date() } },
  );
  if (!user) {
    console.error(`no account for ${email}`);
    process.exitCode = 1;
  } else {
    await collection(mongo.db, 'auditLogs').insertOne({
      _id: new ObjectId(),
      actorId: null,
      actorRole: 'system',
      action: role === 'admin' ? 'admin.role_granted' : 'admin.role_removed',
      targetType: 'user',
      targetId: user._id.toHexString(),
      ipHash: null,
      userAgent: 'cli',
      meta: {},
      createdAt: new Date(),
    });
    console.log(`${email} is now ${role}`);
  }
} finally {
  await mongo.close();
}
