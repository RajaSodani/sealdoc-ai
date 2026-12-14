import { Router } from 'express';
import { collection, ObjectId, type AiModelDoc, type UserDoc, type WithId } from '@sealdoc/db';
import { z } from 'zod';
import { grantCredits, ledgerTotal } from '../credits/ledger';
import { audit } from '../audit';
import { authOf, requireAdmin, requireAuth } from '../auth/middleware';
import { RESET_TTL_SECONDS, newOpaqueToken, sha256 } from '../auth/tokens';
import type { AppContext } from '../context';
import { HttpError, parse } from '../http/errors';

const hexId = z.string().regex(/^[0-9a-f]{24}$/);

/** What an admin sees of a user: account facts and totals, never names of files or any content. */
function adminUserView(u: WithId<UserDoc>, totals?: { documents: number; storageBytes: number }) {
  return {
    id: u._id.toHexString(),
    email: u.email,
    role: u.role,
    status: u.status,
    credits: u.credits,
    defaultModel: u.preferences.defaultModel,
    documents: totals?.documents ?? 0,
    storageBytes: totals?.storageBytes ?? 0,
    lastLoginAt: u.lastLoginAt,
    createdAt: u.createdAt,
  };
}

function userIdOf(raw: unknown): ObjectId {
  if (typeof raw !== 'string' || !/^[0-9a-f]{24}$/.test(raw)) throw new HttpError(404, 'not_found');
  return new ObjectId(raw);
}

/**
 * Admin routes reach users, credits, models, usage totals and audit logs only. No admin
 * route returns document text, file names, titles, chat messages or labels: those are
 * encrypted with each user's key, and the admin console never asks for them.
 */
export function adminRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAuth(ctx), requireAdmin);

  /**
   * Issues a one-time password reset link, valid 30 minutes. The admin shares it with the user
   * directly; the admin never sees or sets the password.
   */
  router.post('/users/:id/reset-link', async (req, res) => {
    const id = req.params.id;
    if (typeof id !== 'string' || !ObjectId.isValid(id)) throw new HttpError(404, 'not_found');
    const userId = new ObjectId(id);
    const user = await collection(ctx.mongo.db, 'users').findOne(
      { _id: userId },
      { projection: { _id: 1, role: 1 } },
    );
    if (!user) throw new HttpError(404, 'not_found');
    // A reset link for an admin would let whoever holds it take over the console.
    if (user.role === 'admin') throw new HttpError(403, 'admin_protected');

    const tokens = collection(ctx.mongo.db, 'authTokens');
    const now = new Date();
    // Only the newest link works.
    await tokens.updateMany(
      { userId, type: 'password_reset', usedAt: null, revokedAt: null },
      { $set: { revokedAt: now } },
    );
    const token = newOpaqueToken();
    const expiresAt = new Date(now.getTime() + RESET_TTL_SECONDS * 1000);
    await tokens.insertOne({
      _id: new ObjectId(),
      userId,
      type: 'password_reset',
      tokenHash: sha256(token),
      family: null,
      userAgent: null,
      ipHash: null,
      createdAt: now,
      expiresAt,
      usedAt: null,
      revokedAt: null,
    });
    await audit(ctx, req, {
      action: 'admin.reset_link_issued',
      actorId: authOf(req).userId,
      actorRole: 'admin',
      targetType: 'user',
      targetId: id,
    });
    // The token sits in the URL fragment, so it never reaches server logs or Referer headers.
    res.status(201).json({ url: `${ctx.env.WEB_ORIGIN}/reset-password#token=${token}`, expiresAt });
  });

  router.get('/users', async (req, res) => {
    const q = parse(
      z.object({
        search: z.string().trim().max(200).optional(),
        status: z.enum(['active', 'suspended']).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        before: z.iso.datetime().optional(),
      }),
      req.query,
    );
    const filter: Record<string, unknown> = {};
    if (q.search)
      filter.email = { $regex: q.search.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') };
    if (q.status) filter.status = q.status;
    if (q.before) filter.createdAt = { $lt: new Date(q.before) };
    const users = await collection(ctx.mongo.db, 'users')
      .find(filter, {
        sort: { createdAt: -1 },
        limit: q.limit,
        projection: { passwordHash: 0, keys: 0, labels: 0, security: 0 },
      })
      .toArray();
    const totals = await collection(ctx.mongo.db, 'documents')
      .aggregate<{ _id: ObjectId; documents: number; storageBytes: number }>([
        { $match: { userId: { $in: users.map((u) => u._id) }, deletedAt: null } },
        {
          $group: { _id: '$userId', documents: { $sum: 1 }, storageBytes: { $sum: '$sizeBytes' } },
        },
      ])
      .toArray();
    const byUser = new Map(totals.map((t) => [t._id.toHexString(), t]));
    res.json({ users: users.map((u) => adminUserView(u, byUser.get(u._id.toHexString()))) });
  });

  /**
   * Suspend or restore an account, or make it an admin. Suspension signs the user out everywhere.
   * Admin accounts are refused.
   */
  router.patch('/users/:id', async (req, res) => {
    const actor = authOf(req).userId;
    const userId = userIdOf(req.params.id);
    const body = parse(
      z
        .object({
          status: z.enum(['active', 'suspended']).optional(),
          role: z.enum(['user', 'admin']).optional(),
        })
        .strict(),
      req.body,
    );
    if (userId.equals(actor)) throw new HttpError(400, 'cannot_change_self');
    const users = collection(ctx.mongo.db, 'users');
    const before = await users.findOne({ _id: userId }, { projection: { role: 1, status: 1 } });
    if (!before) throw new HttpError(404, 'not_found');
    // Admin accounts cannot be suspended or demoted from the console, so one admin can never
    // lock out another. The ADMIN_EMAIL account is managed from the environment.
    if (before.role === 'admin') throw new HttpError(403, 'admin_protected');
    const updated = await users.findOneAndUpdate(
      { _id: userId },
      { $set: { ...(body as Partial<Pick<UserDoc, 'role' | 'status'>>), updatedAt: new Date() } },
      { returnDocument: 'after', projection: { passwordHash: 0, keys: 0, labels: 0, security: 0 } },
    );
    if (!updated) throw new HttpError(404, 'not_found');
    if (body.status === 'suspended') {
      await collection(ctx.mongo.db, 'authTokens').updateMany(
        { userId, type: 'refresh', revokedAt: null },
        { $set: { revokedAt: new Date() } },
      );
    }
    await audit(ctx, req, {
      action: 'admin.user_updated',
      actorId: actor,
      actorRole: 'admin',
      targetType: 'user',
      targetId: userId.toHexString(),
      meta: { before: { role: before.role, status: before.status }, after: body },
    });
    res.json({ user: adminUserView(updated) });
  });

  /** Adds credits (or removes them, with a negative amount). requestId makes a retry safe. */
  router.post('/users/:id/credits', async (req, res) => {
    const actor = authOf(req).userId;
    const userId = userIdOf(req.params.id);
    const body = parse(
      z
        .object({
          amount: z
            .number()
            .int()
            .min(-1_000_000)
            .max(1_000_000)
            .refine((n) => n !== 0),
          note: z.string().trim().max(200).optional(),
          requestId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
        })
        .strict(),
      req.body,
    );
    const balance = await grantCredits(ctx.mongo, {
      userId,
      amount: body.amount,
      type: body.amount > 0 ? 'admin_topup' : 'adjustment',
      actorId: actor,
      note: body.note ?? null,
      idempotencyKey: `admin:${body.requestId}`,
    });
    if (balance === null) throw new HttpError(409, 'already_applied');
    await audit(ctx, req, {
      action: 'admin.credit_topup',
      actorId: actor,
      actorRole: 'admin',
      targetType: 'user',
      targetId: userId.toHexString(),
      meta: { amount: body.amount },
    });
    res.status(201).json({ balance, ledgerTotal: await ledgerTotal(ctx.mongo, userId) });
  });

  /** Totals for the dashboard: counts and credit use by model and day. No content. */
  router.get('/usage', async (req, res) => {
    const { days } = parse(
      z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }),
      req.query,
    );
    const since = new Date(Date.now() - days * 86_400_000);
    const db = ctx.mongo.db;
    const [users, active, documents, storage, messages, byModel, byDay] = await Promise.all([
      collection(db, 'users').countDocuments({}),
      collection(db, 'users').countDocuments({ lastLoginAt: { $gte: since } }),
      collection(db, 'documents').countDocuments({ deletedAt: null, status: 'ready' }),
      collection(db, 'documents')
        .aggregate<{ bytes: number }>([
          { $match: { deletedAt: null } },
          { $group: { _id: null, bytes: { $sum: '$sizeBytes' } } },
        ])
        .toArray(),
      collection(db, 'messages').countDocuments({ role: 'assistant', createdAt: { $gte: since } }),
      collection(db, 'creditTransactions')
        .aggregate<{ _id: string; credits: number; input: number; output: number; calls: number }>([
          { $match: { type: 'usage', createdAt: { $gte: since } } },
          {
            $group: {
              _id: '$model',
              credits: { $sum: { $multiply: ['$amount', -1] } },
              input: { $sum: '$tokens.input' },
              output: { $sum: '$tokens.output' },
              calls: { $sum: 1 },
            },
          },
          { $sort: { credits: -1 } },
        ])
        .toArray(),
      collection(db, 'creditTransactions')
        .aggregate<{ _id: string; credits: number }>([
          { $match: { type: 'usage', createdAt: { $gte: since } } },
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
              credits: { $sum: { $multiply: ['$amount', -1] } },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray(),
    ]);
    res.json({
      days,
      users,
      activeUsers: active,
      documents,
      storageBytes: storage[0]?.bytes ?? 0,
      answers: messages,
      byModel: byModel.map((m) => ({
        model: m._id,
        credits: m.credits,
        inputTokens: m.input,
        outputTokens: m.output,
        calls: m.calls,
      })),
      byDay: byDay.map((d) => ({ day: d._id, credits: d.credits })),
    });
  });

  router.get('/models', async (_req, res) => {
    const models = await collection(ctx.mongo.db, 'aiModels')
      .find({})
      .sort({ isDefault: -1, _id: 1 })
      .toArray();
    // `ready`: the server has a key for this model's provider, so it can actually answer.
    res.json({
      models: models.map(({ _id, ...m }) => ({
        id: _id,
        ...m,
        costPer1mInputUsd: m.costPer1mInputUsd ?? null,
        costPer1mOutputUsd: m.costPer1mOutputUsd ?? null,
        ready: m.provider !== 'gemini' && ctx.ai.chat(m.provider) !== null,
      })),
      offline: ctx.env.AI_PROVIDER === 'fake',
    });
  });

  router.patch('/models/:id', async (req, res) => {
    const id = String(req.params.id);
    const body = parse(
      z
        .object({
          displayName: z.string().trim().min(1).max(60).optional(),
          enabled: z.boolean().optional(),
          isDefault: z.literal(true).optional(),
          multiplier: z.number().min(0.01).max(100).optional(),
          creditsPer1kInput: z.number().min(0).max(10_000).optional(),
          creditsPer1kOutput: z.number().min(0).max(10_000).optional(),
          // The provider's own price, US dollars per million tokens; null clears it.
          costPer1mInputUsd: z.number().min(0).max(10_000).nullable().optional(),
          costPer1mOutputUsd: z.number().min(0).max(10_000).nullable().optional(),
        })
        .strict(),
      req.body,
    );
    const models = collection(ctx.mongo.db, 'aiModels');
    const model = await models.findOne({ _id: id });
    if (!model) throw new HttpError(404, 'not_found');
    if ((body.enabled === false && model.isDefault) || (body.isDefault && body.enabled === false)) {
      throw new HttpError(400, 'default_must_stay_enabled');
    }
    if (body.isDefault && !model.enabled && body.enabled !== true)
      throw new HttpError(400, 'enable_first');
    if (body.isDefault && (model.provider === 'gemini' || ctx.ai.chat(model.provider) === null))
      throw new HttpError(400, 'provider_not_configured', { provider: model.provider });
    const session = ctx.mongo.client.startSession();
    try {
      await session.withTransaction(async () => {
        if (body.isDefault)
          await models.updateMany(
            { _id: { $ne: id } },
            { $set: { isDefault: false } },
            { session },
          );
        await models.updateOne({ _id: id }, { $set: body as Partial<AiModelDoc> }, { session });
      });
    } finally {
      await session.endSession();
    }
    await audit(ctx, req, {
      action: 'admin.model_updated',
      actorId: authOf(req).userId,
      actorRole: 'admin',
      targetType: 'model',
      targetId: id,
      meta: { changes: body },
    });
    const updated = await models.findOne({ _id: id });
    res.json({ model: updated ? { ...updated, id: updated._id, _id: undefined } : null });
  });

  router.get('/audit', async (req, res) => {
    const q = parse(
      z.object({
        action: z
          .string()
          .regex(/^[a-z_.]{1,60}$/)
          .optional(),
        actorId: hexId.optional(),
        targetId: z.string().max(60).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(100),
        before: z.iso.datetime().optional(),
      }),
      req.query,
    );
    const filter: Record<string, unknown> = {};
    if (q.action) filter.action = q.action;
    if (q.actorId) filter.actorId = new ObjectId(q.actorId);
    if (q.targetId) filter.targetId = q.targetId;
    if (q.before) filter.createdAt = { $lt: new Date(q.before) };
    const rows = await collection(ctx.mongo.db, 'auditLogs')
      .find(filter, { sort: { createdAt: -1 }, limit: q.limit })
      .toArray();
    res.json({
      entries: rows.map((r) => ({
        id: r._id.toHexString(),
        action: r.action,
        actorId: r.actorId?.toHexString() ?? null,
        actorRole: r.actorRole,
        targetType: r.targetType,
        targetId: r.targetId,
        meta: r.meta,
        createdAt: r.createdAt,
      })),
    });
  });

  return router;
}
