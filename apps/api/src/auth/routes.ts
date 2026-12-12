import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { MongoServerError } from 'mongodb';
import { z } from 'zod';
import { createUserKey } from '@sealdoc/crypto';
import { collection, ObjectId, type UserDoc, type WithId } from '@sealdoc/db';
import { DEFAULT_MODEL } from '@sealdoc/shared';
import { audit } from '../audit';
import { hashIp, type AppContext } from '../context';
import { HttpError, parse } from '../http/errors';
import { authOf, requireAuth } from './middleware';
import {
  PASSWORD_MAX,
  PASSWORD_MIN,
  hashPassword,
  verifyAgainstDummy,
  verifyPassword,
} from './passwords';
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  REFRESH_TTL_SECONDS,
  clearSessionCookies,
  csrfTokenFor,
  newOpaqueToken,
  setSessionCookies,
  sha256,
  signAccessToken,
  verifyAccessToken,
} from './tokens';

export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const password = z.string().min(PASSWORD_MIN).max(PASSWORD_MAX);

const registerBody = z.object({ email, password, captchaToken: z.string().max(4096).optional() });
const loginBody = z.object({ email, password: z.string().min(1).max(PASSWORD_MAX) });
const resetBody = z.object({ token: z.string().min(20).max(200), password });

/** What the web app sees about the signed-in user. Never keys, hashes or security counters. */
export function publicUser(user: WithId<UserDoc>) {
  return {
    id: user._id.toHexString(),
    email: user.email,
    role: user.role,
    credits: user.credits,
    preferences: user.preferences,
    createdAt: user.createdAt,
  };
}

/** Starts a session (a new family) or continues one, sets cookies and returns the CSRF token. */
async function issueSession(
  ctx: AppContext,
  req: Request,
  res: Response,
  user: WithId<UserDoc>,
  family: string = randomUUID(),
): Promise<string> {
  const refresh = newOpaqueToken();
  const now = new Date();
  await collection(ctx.mongo.db, 'authTokens').insertOne({
    _id: new ObjectId(),
    userId: user._id,
    type: 'refresh',
    tokenHash: sha256(refresh),
    family,
    userAgent: req.get('user-agent')?.slice(0, 200) ?? null,
    ipHash: hashIp(ctx, req.ip),
    createdAt: now,
    expiresAt: new Date(now.getTime() + REFRESH_TTL_SECONDS * 1000),
    usedAt: null,
    revokedAt: null,
  });
  const access = await signAccessToken(ctx, {
    sub: user._id.toHexString(),
    role: user.role,
    fam: family,
  });
  setSessionCookies(ctx, res, access, refresh);
  return csrfTokenFor(ctx, family);
}

async function revokeFamily(ctx: AppContext, family: string): Promise<void> {
  await collection(ctx.mongo.db, 'authTokens').updateMany(
    { family, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
}

function limiter(windowMs: number, limit: number) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ error: 'rate_limited' });
    },
  });
}

export function authRoutes(ctx: AppContext): Router {
  const router = Router();
  const users = collection(ctx.mongo.db, 'users');
  const tokens = collection(ctx.mongo.db, 'authTokens');

  router.post(
    '/register',
    limiter(60 * 60 * 1000, ctx.limits.registerPerHour),
    async (req, res) => {
      const body = parse(registerBody, req.body);
      if (ctx.captcha.enabled && !(await ctx.captcha.verify(body.captchaToken, req.ip))) {
        throw new HttpError(400, 'captcha_failed');
      }

      const userId = new ObjectId();
      const { stored } = await createUserKey(ctx.keys, userId.toHexString());
      const now = new Date();
      const signup = ctx.env.SIGNUP_CREDITS;
      const user: WithId<UserDoc> = {
        _id: userId,
        email: body.email,
        passwordHash: await hashPassword(body.password),
        emailVerifiedAt: null,
        role: 'user',
        status: 'active',
        credits: { balance: signup, reserved: 0 },
        keys: stored,
        labels: [],
        security: { failedLogins: 0, lockedUntil: null, mfa: { enabled: false } },
        preferences: { defaultModel: DEFAULT_MODEL },
        lastLoginAt: now,
        createdAt: now,
        updatedAt: now,
      };

      // The account and its signup credits are written together or not at all.
      const session = ctx.mongo.client.startSession();
      try {
        await session.withTransaction(async () => {
          await users.insertOne(user, { session });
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

      await audit(ctx, req, {
        action: 'auth.register',
        actorId: userId,
        meta: { signupCredits: signup },
      });
      const csrfToken = await issueSession(ctx, req, res, user);
      res.status(201).json({ user: publicUser(user), csrfToken });
    },
  );

  router.post('/login', limiter(15 * 60 * 1000, ctx.limits.loginPer15Min), async (req, res) => {
    const body = parse(loginBody, req.body);
    const user = await users.findOne({ email: body.email });
    if (!user) {
      await verifyAgainstDummy(body.password);
      await audit(ctx, req, {
        action: 'auth.login_failed',
        actorId: null,
        meta: { reason: 'unknown_email' },
      });
      throw new HttpError(401, 'invalid_credentials');
    }

    const now = new Date();
    if (user.security.lockedUntil && user.security.lockedUntil > now) {
      const retryAfterSeconds = Math.ceil(
        (user.security.lockedUntil.getTime() - now.getTime()) / 1000,
      );
      throw new HttpError(423, 'account_locked', { retryAfterSeconds });
    }

    if (!(await verifyPassword(user.passwordHash, body.password))) {
      const updated = await users.findOneAndUpdate(
        { _id: user._id },
        { $inc: { 'security.failedLogins': 1 } },
        { returnDocument: 'after' },
      );
      const failures = updated?.security.failedLogins ?? MAX_FAILED_LOGINS;
      if (failures >= MAX_FAILED_LOGINS) {
        await users.updateOne(
          { _id: user._id },
          {
            $set: {
              'security.failedLogins': 0,
              'security.lockedUntil': new Date(now.getTime() + LOCK_MINUTES * 60 * 1000),
            },
          },
        );
        await audit(ctx, req, { action: 'auth.locked', actorId: user._id });
        throw new HttpError(423, 'account_locked', { retryAfterSeconds: LOCK_MINUTES * 60 });
      }
      await audit(ctx, req, {
        action: 'auth.login_failed',
        actorId: user._id,
        meta: { reason: 'password' },
      });
      throw new HttpError(401, 'invalid_credentials');
    }

    if (user.status !== 'active') throw new HttpError(403, 'account_suspended');

    await users.updateOne(
      { _id: user._id },
      { $set: { 'security.failedLogins': 0, 'security.lockedUntil': null, lastLoginAt: now } },
    );
    await audit(ctx, req, { action: 'auth.login', actorId: user._id, actorRole: user.role });
    const csrfToken = await issueSession(ctx, req, res, user);
    res.json({ user: publicUser(user), csrfToken });
  });

  router.post('/refresh', async (req, res) => {
    const presented = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (!presented) throw new HttpError(401, 'unauthenticated');
    const row = await tokens.findOne({ tokenHash: sha256(presented), type: 'refresh' });
    if (!row?.family) {
      clearSessionCookies(ctx, res);
      throw new HttpError(401, 'unauthenticated');
    }

    // Claim the token: only one request can use it. A second use means it was stolen.
    const now = new Date();
    const claimed = await tokens.updateOne(
      { _id: row._id, usedAt: null, revokedAt: null, expiresAt: { $gt: now } },
      { $set: { usedAt: now } },
    );
    if (claimed.modifiedCount === 0) {
      clearSessionCookies(ctx, res);
      if (row.usedAt || row.revokedAt) {
        await revokeFamily(ctx, row.family);
        await audit(ctx, req, { action: 'auth.refresh_reuse', actorId: row.userId });
        throw new HttpError(401, 'session_revoked');
      }
      throw new HttpError(401, 'unauthenticated');
    }

    const user = await users.findOne({ _id: row.userId });
    if (!user || user.status !== 'active') {
      await revokeFamily(ctx, row.family);
      clearSessionCookies(ctx, res);
      throw new HttpError(401, 'unauthenticated');
    }
    const csrfToken = await issueSession(ctx, req, res, user, row.family);
    res.json({ user: publicUser(user), csrfToken });
  });

  router.post('/logout', async (req, res) => {
    const presented = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    const families = new Set<string>();
    if (presented) {
      const row = await tokens.findOne({ tokenHash: sha256(presented), type: 'refresh' });
      if (row?.family) families.add(row.family);
    }
    const access = req.cookies?.[ACCESS_COOKIE] as string | undefined;
    const claims = access ? await verifyAccessToken(ctx, access) : null;
    if (claims) families.add(claims.fam);
    for (const family of families) await revokeFamily(ctx, family);
    if (claims) await audit(ctx, req, { action: 'auth.logout', actorId: new ObjectId(claims.sub) });
    clearSessionCookies(ctx, res);
    res.status(204).end();
  });

  router.post(
    '/reset-password',
    limiter(15 * 60 * 1000, ctx.limits.loginPer15Min),
    async (req, res) => {
      const body = parse(resetBody, req.body);
      const now = new Date();
      const row = await tokens.findOneAndUpdate(
        {
          tokenHash: sha256(body.token),
          type: 'password_reset',
          usedAt: null,
          revokedAt: null,
          expiresAt: { $gt: now },
        },
        { $set: { usedAt: now } },
      );
      if (!row) throw new HttpError(400, 'invalid_reset_token');

      await users.updateOne(
        { _id: row.userId },
        {
          $set: {
            passwordHash: await hashPassword(body.password),
            'security.failedLogins': 0,
            'security.lockedUntil': null,
            updatedAt: now,
          },
        },
      );
      // Every device is signed out; the user logs in again with the new password.
      await tokens.updateMany(
        { userId: row.userId, type: 'refresh', revokedAt: null },
        { $set: { revokedAt: now } },
      );
      await audit(ctx, req, { action: 'auth.password_reset', actorId: row.userId });
      clearSessionCookies(ctx, res);
      res.status(204).end();
    },
  );

  /** The CSRF token for the current session, for a page that was reloaded. */
  router.get('/csrf', requireAuth(ctx), (req, res) => {
    res.json({ csrfToken: csrfTokenFor(ctx, authOf(req).family) });
  });

  return router;
}
