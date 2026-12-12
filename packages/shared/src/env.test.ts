import { describe, expect, it } from 'vitest';
import { EnvError, loadServerEnv } from './env';

const LOCAL = { MONGODB_URI: 'mongodb://localhost:27017/?replicaSet=rs0' };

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
    });
    expect(env.NODE_ENV).toBe('production');
  });
});
