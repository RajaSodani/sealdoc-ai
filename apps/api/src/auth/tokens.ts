import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { CookieOptions, Response } from 'express';
import type { AppContext } from '../context';

export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
export const RESET_TTL_SECONDS = 30 * 60;

export const ACCESS_COOKIE = 'sd_at';
export const REFRESH_COOKIE = 'sd_rt';
/** The refresh cookie is only ever sent to the auth routes, at the path the browser uses. */
const refreshPath = (ctx: AppContext) => `${ctx.env.API_PUBLIC_PATH}/auth`;

export interface AccessClaims {
  sub: string;
  role: 'user' | 'admin';
  /** Refresh-token family: one per signed-in device. */
  fam: string;
}

export async function signAccessToken(ctx: AppContext, claims: AccessClaims): Promise<string> {
  return new SignJWT({ role: claims.role, fam: claims.fam })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuedAt()
    .setIssuer('sealdoc-api')
    .setAudience('sealdoc-web')
    .setExpirationTime(`${ACCESS_TTL_SECONDS}s`)
    .sign(ctx.secrets.access);
}

export async function verifyAccessToken(
  ctx: AppContext,
  token: string,
): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(token, ctx.secrets.access, {
      algorithms: ['HS256'],
      issuer: 'sealdoc-api',
      audience: 'sealdoc-web',
    });
    if (typeof payload.sub !== 'string' || typeof payload.fam !== 'string') return null;
    const role = payload.role === 'admin' ? 'admin' : 'user';
    return { sub: payload.sub, role, fam: payload.fam };
  } catch {
    return null;
  }
}

/** Random opaque token for refresh and reset links; only its SHA-256 is stored. */
export function newOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * CSRF token bound to the session's family. The web app sends it back in X-CSRF-Token on every
 * state-changing call; a page on another site cannot read it, so it cannot forge the header.
 */
export function csrfTokenFor(ctx: AppContext, family: string): string {
  return createHmac('sha256', ctx.secrets.csrf).update(family).digest('base64url');
}

export function csrfMatches(ctx: AppContext, family: string, header: string | undefined): boolean {
  if (!header) return false;
  const expected = Buffer.from(csrfTokenFor(ctx, family));
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

function cookieBase(ctx: AppContext): CookieOptions {
  return {
    httpOnly: true,
    secure: ctx.env.NODE_ENV === 'production',
    sameSite: 'strict',
  };
}

export function setSessionCookies(
  ctx: AppContext,
  res: Response,
  access: string,
  refresh: string,
): void {
  res.cookie(ACCESS_COOKIE, access, {
    ...cookieBase(ctx),
    path: '/',
    maxAge: ACCESS_TTL_SECONDS * 1000,
  });
  res.cookie(REFRESH_COOKIE, refresh, {
    ...cookieBase(ctx),
    path: refreshPath(ctx),
    maxAge: REFRESH_TTL_SECONDS * 1000,
  });
}

export function clearSessionCookies(ctx: AppContext, res: Response): void {
  res.clearCookie(ACCESS_COOKIE, { ...cookieBase(ctx), path: '/' });
  res.clearCookie(REFRESH_COOKIE, { ...cookieBase(ctx), path: refreshPath(ctx) });
}
