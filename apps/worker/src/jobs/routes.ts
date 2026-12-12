import { RETRY_HEADER } from '@sealdoc/jobs';
import { Router } from 'express';
import { z } from 'zod';
import type { WorkerContext } from '../context';
import { runIngest } from './runner';

const objectIdHex = z.string().regex(/^[0-9a-f]{24}$/);
const ingestPayload = z.object({ documentId: objectIdHex, userId: objectIdHex }).strict();

/**
 * Job deliveries from the queue. 200 means the queue can forget the job (done, failed for
 * good, or nothing to do); 503 asks it to deliver again later.
 */
export function jobRoutes(ctx: WorkerContext): Router {
  const router = Router();

  router.use(async (req, res, next) => {
    if (!(await ctx.jobAuth.verify(req.headers))) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    next();
  });

  router.post('/ingest', async (req, res) => {
    const payload = ingestPayload.safeParse(req.body);
    if (!payload.success) {
      // A malformed job will never succeed: accept it so the queue drops it.
      res.status(200).json({ outcome: 'skipped' });
      return;
    }
    const retry = Number(req.get(RETRY_HEADER) ?? 0);
    const outcome = await runIngest(
      ctx,
      payload.data,
      Number.isInteger(retry) && retry >= 0 ? retry : 0,
    );
    res.status(outcome === 'retry' ? 503 : 200).json({ outcome });
  });

  return router;
}
