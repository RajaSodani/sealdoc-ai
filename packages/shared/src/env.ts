import { z } from 'zod';
import { EXAMPLE_ADMIN_PASSWORD, EXAMPLE_MASTER_KEY } from './constants';

const port = z.coerce.number().int().min(1).max(65535);

const mongoUri = z
  .string()
  .min(1)
  .refine((v) => v.startsWith('mongodb://') || v.startsWith('mongodb+srv://'), {
    message: 'must start with mongodb:// or mongodb+srv://',
  });

/** Settings every server process (API and worker) reads at startup. */
export const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    /** Set by Cloud Run; when present it wins over API_PORT / WORKER_PORT. */
    PORT: port.optional(),
    API_PORT: port.default(4000),
    WORKER_PORT: port.default(4100),
    /** Browser origin allowed to call the API (CORS and cookies arrive in part 4). */
    WEB_ORIGIN: z.url().default('http://localhost:3000'),
    /**
     * Other addresses that serve the same web app (e.g. the Cloud Run address next to a custom
     * domain), comma separated. They pass the origin checks; links in the app use WEB_ORIGIN.
     */
    EXTRA_WEB_ORIGINS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((o) => o.trim().replace(/\/+$/, ''))
          .filter(Boolean),
      )
      .pipe(z.array(z.url())),
    MONGODB_URI: mongoUri,
    MONGODB_DB_NAME: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,38}$/, 'letters, digits, _ or -, at most 38 characters')
      .default('sealdoc'),
    /** Number of proxies in front of the app (1 on Cloud Run), so client IPs are read correctly. */
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    /**
     * The path the browser uses for the API when the web app forwards it (e.g. /api), so
     * cookie paths match what the browser sees. Empty when the browser calls the API directly.
     */
    API_PUBLIC_PATH: z
      .string()
      .regex(/^(\/[A-Za-z0-9_-]+)*$/, 'a path like /api, or empty')
      .default(''),

    // Encryption keys (part 3). `env` reads MASTER_KEY; on Cloud Run it is mounted from Secret Manager.
    KEY_PROVIDER: z.enum(['env', 'secret-manager']).default('env'),
    MASTER_KEY: z.string().optional(),
    MASTER_KEY_ID: z.string().min(1).max(100).optional(),
    /** projects/<p>/secrets/<s>/versions/<v>, for KEY_PROVIDER=secret-manager. */
    MASTER_KEY_SECRET: z.string().startsWith('projects/').optional(),

    // Sessions (API only).
    /** Signs access tokens. 32+ random characters: openssl rand -base64 48 */
    JWT_SECRET: z.string().min(32, 'must be at least 32 characters').optional(),
    /**
     * The administrator account, created (or kept in sync) when the API starts: the
     * account gets the admin role and this password. Set both or neither.
     */
    ADMIN_EMAIL: z.string().trim().toLowerCase().pipe(z.email().max(254)).optional(),
    ADMIN_PASSWORD: z
      .string()
      .min(12, 'must be at least 12 characters')
      .max(128, 'must be at most 128 characters')
      .optional(),
    /** Credits every new account starts with. Never 0: each sign-up gets some to try the app. */
    SIGNUP_CREDITS: z.coerce
      .number()
      .int()
      .min(1, 'must be at least 1, every new account gets credits')
      .default(500),
    /** Per-IP limits on the auth routes. */
    RATE_LIMIT_REGISTER_PER_HOUR: z.coerce.number().int().min(1).default(5),
    RATE_LIMIT_LOGIN_PER_15_MIN: z.coerce.number().int().min(1).default(20),
    CAPTCHA_PROVIDER: z.enum(['none', 'turnstile']).default('none'),
    TURNSTILE_SECRET_KEY: z.string().optional(),

    // Background jobs (part 8). The API queues them; the worker runs them.
    /** Where queued jobs are delivered: the worker's address. */
    WORKER_URL: z.url().default('http://localhost:4100'),
    /** cloud-tasks in staging and production; http posts straight to the worker locally. */
    JOB_QUEUE: z.enum(['memory', 'http', 'cloud-tasks']).default('http'),
    /** How the worker checks a job came from the queue: a shared secret locally, Google OIDC in the cloud. */
    JOB_AUTH: z.enum(['secret', 'oidc']).default('secret'),
    /** 32+ random characters shared by the API and worker when JOB_AUTH=secret. */
    WORKER_SECRET: z.string().min(32, 'must be at least 32 characters').optional(),
    /** projects/<p>/locations/<l>/queues/<q>, for JOB_QUEUE=cloud-tasks. */
    TASKS_QUEUE: z.string().startsWith('projects/').optional(),
    /** Service account Cloud Tasks signs its OIDC tokens as; the only caller the worker accepts. */
    TASKS_INVOKER_SA: z.email().optional(),

    // AI providers (part 10). Keys come from Secret Manager in the cloud, never from the repo.
    /** openai in staging and production; fake answers offline so the app runs without keys. */
    AI_PROVIDER: z.enum(['openai', 'fake']).default('fake'),
    OPENAI_API_KEY: z.string().min(20).optional(),
    /** Only to point at a compatible gateway; leave unset for api.openai.com. */
    OPENAI_BASE_URL: z.url().optional(),
    OPENAI_EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-small'),
    OPENAI_EMBEDDING_DIMENSIONS: z.coerce.number().int().min(64).max(4096).default(1536),
    /** Vision model that reads scanned pages. */
    OPENAI_OCR_MODEL: z.string().min(1).default('gpt-6-luna'),
    /** Optional: enables Anthropic models in the model picker. */
    ANTHROPIC_API_KEY: z.string().min(20).optional(),
    /** Most scanned pages read per document; pages past this stay empty. */
    OCR_MAX_PAGES: z.coerce.number().int().min(0).max(2000).default(300),
    /** Days a deleted document is kept before the purge removes it for good. */
    PURGE_AFTER_DAYS: z.coerce.number().int().min(0).max(365).default(30),
  })
  .superRefine((env, ctx) => {
    const need = (name: keyof typeof env, when: boolean, message: string) => {
      if (when && !env[name]) ctx.addIssue({ code: 'custom', path: [name], message });
    };
    need('MASTER_KEY', env.KEY_PROVIDER === 'env', 'is required when KEY_PROVIDER=env');
    need(
      'MASTER_KEY_SECRET',
      env.KEY_PROVIDER === 'secret-manager',
      'is required when KEY_PROVIDER=secret-manager',
    );
    need(
      'TURNSTILE_SECRET_KEY',
      env.CAPTCHA_PROVIDER === 'turnstile',
      'is required when CAPTCHA_PROVIDER=turnstile',
    );

    need('WORKER_SECRET', env.JOB_AUTH === 'secret', 'is required when JOB_AUTH=secret');
    need('TASKS_QUEUE', env.JOB_QUEUE === 'cloud-tasks', 'is required when JOB_QUEUE=cloud-tasks');
    need(
      'TASKS_INVOKER_SA',
      env.JOB_QUEUE === 'cloud-tasks' || env.JOB_AUTH === 'oidc',
      'is required for Cloud Tasks and OIDC',
    );

    need('OPENAI_API_KEY', env.AI_PROVIDER === 'openai', 'is required when AI_PROVIDER=openai');
    need('ADMIN_PASSWORD', Boolean(env.ADMIN_EMAIL), 'is required when ADMIN_EMAIL is set');
    need('ADMIN_EMAIL', Boolean(env.ADMIN_PASSWORD), 'is required when ADMIN_PASSWORD is set');

    if (env.NODE_ENV !== 'production') return;
    if (env.AI_PROVIDER === 'fake') {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_PROVIDER'],
        message: 'production needs a real provider: AI_PROVIDER=openai',
      });
    }
    if (env.JOB_AUTH !== 'oidc' || env.JOB_QUEUE !== 'cloud-tasks') {
      ctx.addIssue({
        code: 'custom',
        path: ['JOB_AUTH'],
        message: 'production needs JOB_QUEUE=cloud-tasks and JOB_AUTH=oidc',
      });
    }
    if (env.WORKER_URL.startsWith('http://')) {
      ctx.addIssue({ code: 'custom', path: ['WORKER_URL'], message: 'production needs https' });
    }
    if (env.ADMIN_PASSWORD === EXAMPLE_ADMIN_PASSWORD) {
      ctx.addIssue({
        code: 'custom',
        path: ['ADMIN_PASSWORD'],
        message: 'is the example password; production needs its own',
      });
    }
    if (env.MASTER_KEY?.trim() === EXAMPLE_MASTER_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['MASTER_KEY'],
        message: 'is the example key; production needs its own',
      });
    }
    // Production data must never travel unencrypted: Atlas uses mongodb+srv (TLS by default).
    const tls =
      env.MONGODB_URI.startsWith('mongodb+srv://') || /[?&](tls|ssl)=true/.test(env.MONGODB_URI);
    if (!tls) {
      ctx.addIssue({
        code: 'custom',
        path: ['MONGODB_URI'],
        message: 'production needs TLS: use mongodb+srv:// or add tls=true',
      });
    }
    if (env.WEB_ORIGIN.startsWith('http://')) {
      ctx.addIssue({ code: 'custom', path: ['WEB_ORIGIN'], message: 'production needs https' });
    }
    if (env.EXTRA_WEB_ORIGINS.some((o) => o.startsWith('http://'))) {
      ctx.addIssue({
        code: 'custom',
        path: ['EXTRA_WEB_ORIGINS'],
        message: 'production needs https',
      });
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;
export type ApiEnv = ServerEnv & { JWT_SECRET: string };

export class EnvError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid environment:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'EnvError';
  }
}

/**
 * Validates environment variables and fails fast on anything missing or malformed.
 * Error messages name the variable and the rule, never the value, so a connection
 * string with a password cannot end up in logs.
 */
export function loadServerEnv(source: Record<string, string | undefined> = process.env): ServerEnv {
  const result = serverEnvSchema.safeParse(source);
  if (result.success) return result.data;
  throw new EnvError(describe(result.error.issues));
}

/** The API's settings: everything in ServerEnv plus the session secret. */
export function loadApiEnv(source: Record<string, string | undefined> = process.env): ApiEnv {
  const result = serverEnvSchema.safeParse(source);
  const problems = result.success ? [] : describe(result.error.issues);
  if (result.success && !result.data.JWT_SECRET) problems.push('JWT_SECRET is required');
  if (problems.length > 0 || !result.success) throw new EnvError(problems);
  return result.data as ApiEnv;
}

function describe(issues: z.core.$ZodIssue[]): string[] {
  return issues.map((issue) => {
    const name = issue.path.join('.') || '(root)';
    const message =
      issue.code === 'invalid_type' && issue.input === undefined ? 'is required' : issue.message;
    return `${name} ${message}`;
  });
}
