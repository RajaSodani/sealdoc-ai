import { timingSafeEqual } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import type { ServerEnv } from '@sealdoc/shared';
import { SECRET_HEADER } from './types';

/** Decides whether a request to the worker really came from the job queue. */
export interface JobAuthenticator {
  verify(headers: Record<string, string | string[] | undefined>): Promise<boolean>;
}

function header(headers: Record<string, string | string[] | undefined>, name: string) {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export class SecretAuthenticator implements JobAuthenticator {
  private readonly secret: Buffer;

  constructor(secret: string) {
    this.secret = Buffer.from(secret);
  }

  verify(headers: Record<string, string | string[] | undefined>): Promise<boolean> {
    const given = Buffer.from(header(headers, SECRET_HEADER) ?? '');
    return Promise.resolve(
      given.length === this.secret.length && timingSafeEqual(given, this.secret),
    );
  }
}

/** Minimal surface of google-auth-library's verifier, so tests can stand in for it. */
export interface IdTokenVerifier {
  verifyIdToken(options: { idToken: string; audience: string }): Promise<{
    getPayload(): { email?: string; email_verified?: boolean } | undefined;
  }>;
}

/**
 * Checks the Google-signed OIDC token Cloud Tasks attaches: right audience (the worker's
 * URL) and right signer (the invoker service account). Cloud Run IAM checks it too; this
 * is the second lock.
 */
export class OidcAuthenticator implements JobAuthenticator {
  constructor(
    private readonly audience: string,
    private readonly invokerEmail: string,
    private readonly verifier: IdTokenVerifier = new OAuth2Client(),
  ) {}

  async verify(headers: Record<string, string | string[] | undefined>): Promise<boolean> {
    const auth = header(headers, 'authorization') ?? '';
    if (!auth.startsWith('Bearer ')) return false;
    try {
      const ticket = await this.verifier.verifyIdToken({
        idToken: auth.slice('Bearer '.length),
        audience: this.audience,
      });
      const payload = ticket.getPayload();
      return payload?.email === this.invokerEmail && payload.email_verified === true;
    } catch {
      return false;
    }
  }
}

export function authenticatorFromEnv(
  env: Pick<ServerEnv, 'JOB_AUTH' | 'WORKER_URL' | 'WORKER_SECRET' | 'TASKS_INVOKER_SA'>,
): JobAuthenticator {
  return env.JOB_AUTH === 'oidc'
    ? new OidcAuthenticator(env.WORKER_URL, env.TASKS_INVOKER_SA ?? '')
    : new SecretAuthenticator(env.WORKER_SECRET ?? '');
}
