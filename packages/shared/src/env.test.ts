import { describe, expect, it } from 'vitest';
import { EXAMPLE_MASTER_KEY } from './constants';
import { EnvError, loadApiEnv, loadServerEnv } from './env';

const LOCAL = {
  MONGODB_URI: 'mongodb://localhost:27017/?replicaSet=rs0',
  MASTER_KEY: EXAMPLE_MASTER_KEY,
  WORKER_SECRET: 'local-worker-secret-local-worker-secret',
};

const CLOUD_JOBS = {
  WORKER_URL: 'https://worker.example.run.app',
  JOB_QUEUE: 'cloud-tasks',
  JOB_AUTH: 'oidc',
  TASKS_QUEUE: 'projects/p/locations/l/queues/ingest',
  TASKS_INVOKER_SA: 'tasks@p.iam.gserviceaccount.com',
  AI_PROVIDER: 'openai',
  OPENAI_API_KEY: 'sk-test-0123456789abcdefghij',
};

describe('loadServerEnv', () => {
  it('applies defaults for a minimal local setup', () => {
    const env = loadServerEnv(LOCAL);
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      API_PORT: 4000,
      WORKER_PORT: 4100,
      MONGODB_DB_NAME: 'sealdoc',
      WEB_ORIGIN: 'http://localhost:3000',
    });
  });

  it('always gives new accounts credits: 500 by default, never 0', () => {
    expect(loadServerEnv(LOCAL).SIGNUP_CREDITS).toBe(500);
    expect(loadServerEnv({ ...LOCAL, SIGNUP_CREDITS: '50' }).SIGNUP_CREDITS).toBe(50);
    expect(() => loadServerEnv({ ...LOCAL, SIGNUP_CREDITS: '0' })).toThrow(/SIGNUP_CREDITS/);
  });

  it('takes the admin account from ADMIN_EMAIL and ADMIN_PASSWORD, both or neither', () => {
    const env = loadServerEnv({
      ...LOCAL,
      ADMIN_EMAIL: ' Admin@Example.com ',
      ADMIN_PASSWORD: 'a long enough password',
    });
    expect(env.ADMIN_EMAIL).toBe('admin@example.com');
    expect(() => loadServerEnv({ ...LOCAL, ADMIN_EMAIL: 'admin@example.com' })).toThrow(
      /ADMIN_PASSWORD/,
    );
    expect(() =>
      loadServerEnv({ ...LOCAL, ADMIN_EMAIL: 'admin@example.com', ADMIN_PASSWORD: 'short' }),
    ).toThrow(/ADMIN_PASSWORD/);
  });

  it('coerces ports from strings', () => {
    expect(loadServerEnv({ ...LOCAL, API_PORT: '5050' }).API_PORT).toBe(5050);
  });

  it('names every missing or invalid variable', () => {
    try {
      loadServerEnv({ API_PORT: 'abc' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EnvError);
      const { problems } = err as EnvError;
      expect(problems).toContain('MONGODB_URI is required');
      expect(problems.some((p) => p.startsWith('API_PORT'))).toBe(true);
    }
  });

  it('never echoes values in the error message', () => {
    const secret = 'postgres://admin:s3cr3t-pa55@db.example.com';
    expect(() => loadServerEnv({ MONGODB_URI: secret })).toThrow(EnvError);
    try {
      loadServerEnv({ MONGODB_URI: secret });
    } catch (err) {
      expect((err as Error).message).not.toContain('s3cr3t');
    }
  });

  it('requires TLS to MongoDB and https origin in production', () => {
    expect(() => loadServerEnv({ ...LOCAL, NODE_ENV: 'production' })).toThrow(
      /MONGODB_URI production needs TLS/,
    );
    const env = loadServerEnv({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb+srv://cluster0.example.mongodb.net',
      WEB_ORIGIN: 'https://app.sealdoc.ai',
      KEY_PROVIDER: 'secret-manager',
      MASTER_KEY_SECRET: 'projects/p/secrets/master/versions/latest',
      ...CLOUD_JOBS,
    });
    expect(env.NODE_ENV).toBe('production');
  });

  it('reads extra web addresses and needs https for them in production', () => {
    expect(loadServerEnv(LOCAL).EXTRA_WEB_ORIGINS).toEqual([]);
    const prod = {
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb+srv://cluster0.example.mongodb.net',
      WEB_ORIGIN: 'https://app.sealdoc.ai',
      KEY_PROVIDER: 'secret-manager',
      MASTER_KEY_SECRET: 'projects/p/secrets/master/versions/latest',
      ...CLOUD_JOBS,
    };
    const env = loadServerEnv({
      ...prod,
      EXTRA_WEB_ORIGINS: ' https://a.run.app/ , https://b.example.com ',
    });
    expect(env.EXTRA_WEB_ORIGINS).toEqual(['https://a.run.app', 'https://b.example.com']);
    expect(() => loadServerEnv({ ...prod, EXTRA_WEB_ORIGINS: 'http://a.run.app' })).toThrow(
      /EXTRA_WEB_ORIGINS production needs https/,
    );
    expect(() => loadServerEnv({ ...LOCAL, EXTRA_WEB_ORIGINS: 'not a url' })).toThrow(
      /EXTRA_WEB_ORIGINS/,
    );
  });

  it('refuses the example master key in production', () => {
    expect(() =>
      loadServerEnv({
        ...LOCAL,
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://c.example.net',
        WEB_ORIGIN: 'https://app.example.com',
      }),
    ).toThrow(/MASTER_KEY is the example key/);
  });

  it('requires the settings each choice depends on', () => {
    expect(() => loadServerEnv({ MONGODB_URI: LOCAL.MONGODB_URI })).toThrow(
      /MASTER_KEY is required/,
    );
    expect(() => loadServerEnv({ ...LOCAL, CAPTCHA_PROVIDER: 'turnstile' })).toThrow(
      /TURNSTILE_SECRET_KEY/,
    );
    expect(() => loadServerEnv({ ...LOCAL, WORKER_SECRET: undefined })).toThrow(/WORKER_SECRET/);
    expect(() => loadServerEnv({ ...LOCAL, JOB_QUEUE: 'cloud-tasks' })).toThrow(/TASKS_QUEUE/);
  });

  it('production jobs go through Cloud Tasks with OIDC', () => {
    const prod = {
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb+srv://c.example.net',
      WEB_ORIGIN: 'https://app.example.com',
      KEY_PROVIDER: 'secret-manager',
      MASTER_KEY_SECRET: 'projects/p/secrets/master/versions/latest',
    };
    expect(() => loadServerEnv({ ...prod, WORKER_SECRET: LOCAL.WORKER_SECRET })).toThrow(
      /JOB_QUEUE=cloud-tasks and JOB_AUTH=oidc/,
    );
    expect(() =>
      loadServerEnv({ ...prod, ...CLOUD_JOBS, WORKER_URL: 'http://worker.internal' }),
    ).toThrow(/WORKER_URL production needs https/);
  });

  it('production needs a real AI provider with a key', () => {
    expect(() => loadServerEnv({ ...LOCAL, AI_PROVIDER: 'openai' })).toThrow(/OPENAI_API_KEY/);
    expect(() =>
      loadServerEnv({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://c.example.net',
        WEB_ORIGIN: 'https://app.example.com',
        KEY_PROVIDER: 'secret-manager',
        MASTER_KEY_SECRET: 'projects/p/secrets/master/versions/latest',
        ...CLOUD_JOBS,
        AI_PROVIDER: 'fake',
      }),
    ).toThrow(/AI_PROVIDER production needs a real provider/);
    expect(loadServerEnv(LOCAL).AI_PROVIDER).toBe('fake');
  });

  it('the API also needs a long JWT secret', () => {
    expect(() => loadApiEnv(LOCAL)).toThrow(/JWT_SECRET is required/);
    expect(() => loadApiEnv({ ...LOCAL, JWT_SECRET: 'short' })).toThrow(/at least 32/);
    expect(loadApiEnv({ ...LOCAL, JWT_SECRET: 'x'.repeat(32) }).JWT_SECRET).toHaveLength(32);
  });
});
