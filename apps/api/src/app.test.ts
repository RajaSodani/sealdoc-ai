import { healthResponseSchema } from '@sealdoc/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from './app';

describe('api app', () => {
  const app = createApp();

  it('reports healthy on GET /health', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(healthResponseSchema.parse(res.body).service).toBe('api');
  });

  it('sets security headers and hides the framework', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('reports not ready when no database is connected', async () => {
    const res = await request(app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'unavailable' });
  });

  it('returns JSON 404 for unknown routes', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not_found' });
  });
});

describe('describeError', () => {
  it('keeps MongoDB codes always, and messages only when detailed', async () => {
    const { describeError } = await import('./http/errors');
    const err = Object.assign(new Error('E11000 dup key: { email: "a@b.c" }'), {
      name: 'MongoServerError',
      code: 11000,
      codeName: 'DuplicateKey',
    });
    const brief = describeError(err, false);
    expect(brief).toMatchObject({
      type: 'MongoServerError',
      code: 11000,
      codeName: 'DuplicateKey',
    });
    expect(JSON.stringify(brief)).not.toContain('a@b.c');
    expect(describeError(err, true).detail).toContain('E11000');
  });
});
