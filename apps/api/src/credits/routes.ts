import { Router } from 'express';
import { requireAuth } from '../auth/middleware';
import type { AppContext } from '../context';
import { enabledModels } from './ledger';

/** The models a user can pick, with their prices in credits. */
export function modelRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAuth(ctx));
  router.get('/', async (_req, res) => {
    const models = await enabledModels(ctx.mongo);
    res.json({
      models: models.map((m) => ({
        id: m._id,
        provider: m.provider,
        displayName: m.displayName,
        creditsPer1kInput: m.creditsPer1kInput,
        creditsPer1kOutput: m.creditsPer1kOutput,
        multiplier: m.multiplier,
        contextWindow: m.contextWindow,
        isDefault: m.isDefault,
      })),
    });
  });
  return router;
}
