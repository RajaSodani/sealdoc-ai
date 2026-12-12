import { z } from 'zod';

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
    MONGODB_URI: mongoUri,
    MONGODB_DB_NAME: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,38}$/, 'letters, digits, _ or -, at most 38 characters')
      .default('sealdoc'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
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
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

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
  const problems = result.error.issues.map((issue) => {
    const name = issue.path.join('.') || '(root)';
    const message =
      issue.code === 'invalid_type' && issue.input === undefined ? 'is required' : issue.message;
    return `${name} ${message}`;
  });
  throw new EnvError(problems);
}
