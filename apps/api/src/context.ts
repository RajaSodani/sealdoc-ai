import { createHmac, hkdfSync } from 'node:crypto';
import { AiProviders } from '@sealdoc/ai';
import { KeyCache, keyProviderFromEnv, openUserKey, type KeyProvider } from '@sealdoc/crypto';
import { collection, type MongoConnection, type ObjectId } from '@sealdoc/db';
import { queueFromEnv, type JobQueue } from '@sealdoc/jobs';
import { createLogger, type ApiEnv, type Logger } from '@sealdoc/shared';
import { captchaFromEnv, type CaptchaVerifier } from './auth/captcha';
import { HttpError } from './http/errors';

export interface RateLimits {
  /** Registrations per IP per hour. */
  registerPerHour: number;
  /** Login attempts per IP per 15 minutes. */
  loginPer15Min: number;
}

/** Everything a route needs, built once at startup and passed in (tests build their own). */
export interface AppContext {
  env: ApiEnv;
  mongo: MongoConnection;
  keys: KeyProvider;
  userKeys: KeyCache;
  captcha: CaptchaVerifier;
  limits: RateLimits;
  log: Logger;
  /** Background jobs: Cloud Tasks in the cloud, straight to the worker locally. */
  jobs: JobQueue;
  /** Chat models and query embeddings. */
  ai: AiProviders;
  /** HMAC keys derived from JWT_SECRET, one per purpose. */
  secrets: { access: Uint8Array; csrf: Buffer; ip: Buffer };
}

function derive(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), `sealdoc/${purpose}/v1`, 32));
}

export function createContext(
  env: ApiEnv,
  mongo: MongoConnection,
  overrides: Partial<Pick<AppContext, 'keys' | 'captcha' | 'limits' | 'log' | 'jobs' | 'ai'>> = {},
): AppContext {
  const log =
    overrides.log ?? createLogger('api', env.NODE_ENV === 'test' ? 'error' : env.LOG_LEVEL);
  return {
    env,
    mongo,
    keys: overrides.keys ?? keyProviderFromEnv(env),
    userKeys: new KeyCache(),
    log,
    jobs:
      overrides.jobs ??
      queueFromEnv(env, (err) => {
        log.warn('job delivery failed', { type: err instanceof Error ? err.name : typeof err });
      }),
    ai: overrides.ai ?? new AiProviders(env),
    captcha: overrides.captcha ?? captchaFromEnv(env),
    limits: overrides.limits ?? {
      registerPerHour: env.RATE_LIMIT_REGISTER_PER_HOUR,
      loginPer15Min: env.RATE_LIMIT_LOGIN_PER_15_MIN,
    },
    secrets: {
      access: derive(env.JWT_SECRET, 'access-token'),
      csrf: derive(env.JWT_SECRET, 'csrf'),
      ip: derive(env.JWT_SECRET, 'ip-hash'),
    },
  };
}

/** Client IPs are personal data, so audit logs and tokens keep only a keyed hash. */
export function hashIp(ctx: AppContext, ip: string | undefined): string | null {
  if (!ip) return null;
  return createHmac('sha256', ctx.secrets.ip).update(ip).digest('hex').slice(0, 32);
}

/** The signed-in user's key, unwrapped with the master key and cached in memory for a few minutes. */
export async function userKeyFor(ctx: AppContext, userId: ObjectId): Promise<Buffer> {
  return ctx.userKeys.get(userId.toHexString(), async () => {
    const user = await collection(ctx.mongo.db, 'users').findOne(
      { _id: userId },
      { projection: { keys: 1 } },
    );
    if (!user) throw new HttpError(401, 'unauthenticated');
    return openUserKey(ctx.keys, userId.toHexString(), user.keys);
  });
}
