import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { collection, forUser, ObjectId, type UserScope } from '@sealdoc/db';
import type { AppContext } from '../context';
import { HttpError } from '../http/errors';
import { ACCESS_COOKIE, csrfMatches, verifyAccessToken } from './tokens';

export interface AuthState {
  userId: ObjectId;
  role: 'user' | 'admin';
  family: string;
  /** The only way route handlers reach user data: every query is limited to this user. */
  scope: UserScope;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express's own extension point
  namespace Express {
    interface Request {
      auth?: AuthState;
    }
  }
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** True for the web app's own address or one of the other addresses serving it. */
export function isWebOrigin(ctx: AppContext, origin: string): boolean {
  return origin === ctx.env.WEB_ORIGIN || ctx.env.EXTRA_WEB_ORIGINS.includes(origin);
}

/** Refuses state-changing requests sent by a page on another origin. */
export function originCheck(ctx: AppContext): RequestHandler {
  return (req, _res, next) => {
    const origin = req.get('origin');
    if (UNSAFE.has(req.method) && origin && !isWebOrigin(ctx, origin)) {
      next(new HttpError(403, 'bad_origin'));
      return;
    }
    next();
  };
}

/**
 * Verifies the access cookie, then re-reads the user so a suspension or role change applies at
 * once. State-changing calls must also carry the session's CSRF token.
 */
export function requireAuth(ctx: AppContext): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const token = req.cookies?.[ACCESS_COOKIE] as string | undefined;
    const claims = token ? await verifyAccessToken(ctx, token) : null;
    if (!claims || !ObjectId.isValid(claims.sub)) throw new HttpError(401, 'unauthenticated');

    const userId = new ObjectId(claims.sub);
    const user = await collection(ctx.mongo.db, 'users').findOne(
      { _id: userId },
      { projection: { role: 1, status: 1 } },
    );
    if (!user || user.status !== 'active') throw new HttpError(401, 'unauthenticated');

    if (UNSAFE.has(req.method) && !csrfMatches(ctx, claims.fam, req.get('x-csrf-token'))) {
      throw new HttpError(403, 'bad_csrf');
    }
    req.auth = {
      userId,
      role: user.role,
      family: claims.fam,
      scope: forUser(ctx.mongo.db, userId),
    };
    next();
  };
}

export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (req.auth?.role !== 'admin') throw new HttpError(403, 'forbidden');
  next();
};

export function authOf(req: Request): AuthState {
  if (!req.auth) throw new HttpError(401, 'unauthenticated');
  return req.auth;
}
