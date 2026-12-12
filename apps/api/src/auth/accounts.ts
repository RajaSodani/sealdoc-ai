import { createUserKey } from '@sealdoc/crypto';
import { collection, ObjectId, type UserDoc, type WithId } from '@sealdoc/db';
import { DEFAULT_MODEL } from '@sealdoc/shared';
import { MongoServerError } from 'mongodb';
import { audit } from '../audit';
import type { AppContext } from '../context';
import { HttpError } from '../http/errors';
import { hashPassword, verifyPassword } from './passwords';

/**
 * Creates an account with its own encryption key and its sign-up credits, written
 * together or not at all. Throws 409 `email_taken` if the email is in use.
 */
export async function createAccount(
  ctx: AppContext,
  input: { email: string; password: string; role: UserDoc['role'] },
): Promise<WithId<UserDoc>> {
  const userId = new ObjectId();
  const { stored } = await createUserKey(ctx.keys, userId.toHexString());
  const now = new Date();
  const signup = ctx.env.SIGNUP_CREDITS;
  const user: WithId<UserDoc> = {
    _id: userId,
    email: input.email,
    passwordHash: await hashPassword(input.password),
    emailVerifiedAt: null,
    role: input.role,
    status: 'active',
    credits: { balance: signup, reserved: 0 },
    keys: stored,
    labels: [],
    security: { failedLogins: 0, lockedUntil: null, mfa: { enabled: false } },
    preferences: { defaultModel: DEFAULT_MODEL },
    lastLoginAt: input.role === 'admin' ? null : now,
    createdAt: now,
    updatedAt: now,
  };

  const session = ctx.mongo.client.startSession();
  try {
    await session.withTransaction(async () => {
      await collection(ctx.mongo.db, 'users').insertOne(user, { session });
      if (signup > 0) {
        await collection(ctx.mongo.db, 'creditTransactions').insertOne(
          {
            _id: new ObjectId(),
            userId,
            type: 'signup_grant',
            amount: signup,
            balanceAfter: signup,
            ref: null,
            model: null,
            tokens: null,
            multiplier: null,
            actorId: null,
            note: null,
            idempotencyKey: `signup:${userId.toHexString()}`,
            createdAt: now,
          },
          { session },
        );
      }
    });
  } catch (err) {
    if (err instanceof MongoServerError && err.code === 11000)
      throw new HttpError(409, 'email_taken');
    throw err;
  } finally {
    await session.endSession();
  }
  return user;
}

/**
 * Makes sure the administrator from ADMIN_EMAIL / ADMIN_PASSWORD exists, is active, has
 * the admin role and signs in with that password. Runs at API start; the environment is
 * the source of truth, so changing ADMIN_PASSWORD and restarting changes the password
 * (and signs that account out everywhere). Returns what it did, for the log.
 */
export async function ensureAdminFromEnv(
  ctx: AppContext,
): Promise<'skipped' | 'created' | 'updated' | 'unchanged'> {
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = ctx.env;
  if (!email || !password) return 'skipped';
  const users = collection(ctx.mongo.db, 'users');
  const existing = await users.findOne({ email });

  if (!existing) {
    let created: WithId<UserDoc>;
    try {
      created = await createAccount(ctx, { email, password, role: 'admin' });
    } catch (err) {
      // Another API instance created it at the same moment.
      if (err instanceof HttpError && err.code === 'email_taken') return 'unchanged';
      throw err;
    }
    await audit(ctx, null, {
      action: 'admin.bootstrapped',
      actorRole: 'system',
      targetType: 'user',
      targetId: created._id.toHexString(),
    });
    return 'created';
  }

  const set: Partial<UserDoc> = {};
  const passwordChanged = !(await verifyPassword(existing.passwordHash, password));
  if (passwordChanged) set.passwordHash = await hashPassword(password);
  if (existing.role !== 'admin') set.role = 'admin';
  if (existing.status !== 'active') set.status = 'active';
  if (existing.security.lockedUntil || existing.security.failedLogins > 0) {
    set.security = { ...existing.security, failedLogins: 0, lockedUntil: null };
  }
  if (Object.keys(set).length === 0) return 'unchanged';

  await users.updateOne({ _id: existing._id }, { $set: { ...set, updatedAt: new Date() } });
  if (passwordChanged) {
    await collection(ctx.mongo.db, 'authTokens').updateMany(
      { userId: existing._id, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
  }
  await audit(ctx, null, {
    action: 'admin.bootstrapped',
    actorRole: 'system',
    targetType: 'user',
    targetId: existing._id.toHexString(),
    meta: { changed: Object.keys(set).filter((k) => k !== 'passwordHash'), passwordChanged },
  });
  return 'updated';
}
