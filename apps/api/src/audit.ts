import type { Request } from 'express';
import { collection, ObjectId } from '@sealdoc/db';
import { hashIp, type AppContext } from './context';

export interface AuditEntry {
  action: string;
  actorId?: ObjectId | null;
  actorRole?: 'user' | 'admin' | 'system';
  targetType?: string;
  targetId?: string;
  /** Ids and counts only: never document text, chat text, passwords or tokens. */
  meta?: Record<string, unknown>;
}

export async function audit(
  ctx: AppContext,
  req: Request | null,
  entry: AuditEntry,
): Promise<void> {
  await collection(ctx.mongo.db, 'auditLogs').insertOne({
    _id: new ObjectId(),
    actorId: entry.actorId ?? null,
    actorRole: entry.actorRole ?? 'user',
    action: entry.action,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    ipHash: req ? hashIp(ctx, req.ip) : null,
    userAgent: req?.get('user-agent')?.slice(0, 200) ?? null,
    meta: entry.meta ?? {},
    createdAt: new Date(),
  });
}
