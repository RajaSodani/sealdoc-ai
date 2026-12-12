import { Router } from 'express';
import { z } from 'zod';
import { publicUser } from '../auth/routes';
import { authOf, requireAuth } from '../auth/middleware';
import { csrfTokenFor } from '../auth/tokens';
import type { AppContext } from '../context';
import { HttpError, parse } from '../http/errors';

const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.iso.datetime().optional(),
});

export function meRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAuth(ctx));

  router.get('/', async (req, res) => {
    const auth = authOf(req);
    const user = await auth.scope.self.get();
    if (!user) throw new HttpError(401, 'unauthenticated');
    res.json({ user: publicUser(user), csrfToken: csrfTokenFor(ctx, auth.family) });
  });

  router.get('/credits/transactions', async (req, res) => {
    const { limit, before } = parse(page, req.query);
    const rows = await authOf(req)
      .scope.creditTransactions.find(before ? { createdAt: { $lt: new Date(before) } } : {}, {
        sort: { createdAt: -1 },
        limit,
        projection: { userId: 0, idempotencyKey: 0, actorId: 0 },
      })
      .toArray();
    res.json({
      transactions: rows.map((r) => ({ ...r, id: r._id.toHexString(), _id: undefined })),
    });
  });

  return router;
}
