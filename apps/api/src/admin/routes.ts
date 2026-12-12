import { Router } from 'express';
import { collection, ObjectId } from '@sealdoc/db';
import { audit } from '../audit';
import { authOf, requireAdmin, requireAuth } from '../auth/middleware';
import { RESET_TTL_SECONDS, newOpaqueToken, sha256 } from '../auth/tokens';
import type { AppContext } from '../context';
import { HttpError } from '../http/errors';

/** Admin routes reach users, credits, models, usage and audit logs only. The rest arrive in part 18. */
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
      { projection: { _id: 1 } },
    );
    if (!user) throw new HttpError(404, 'not_found');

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

  return router;
}
