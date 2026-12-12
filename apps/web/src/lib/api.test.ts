import { describe, expect, it } from 'vitest';
import { ApiClient, ApiError, errorMessage } from './api';

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: Record<string, Response[]>) {
  const calls: Call[] = [];
  const fn = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    const path = new URL(url).pathname;
    const next = responses[path]?.shift();
    return Promise.resolve(next ?? new Response('{}', { status: 500 }));
  };
  return { fn: fn as typeof fetch, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('ApiClient', () => {
  it('sends cookies and the CSRF token on state-changing calls only', async () => {
    const { fn, calls } = fakeFetch({ '/me': [json(200, {})], '/x': [json(200, {})] });
    const client = new ApiClient('http://api.test', fn);
    client.setCsrfToken('tok');
    await client.get('/me');
    await client.post('/x', { a: 1 });
    expect(calls[0]?.init.credentials).toBe('include');
    expect((calls[0]?.init.headers as Record<string, string>)['X-CSRF-Token']).toBeUndefined();
    expect((calls[1]?.init.headers as Record<string, string>)['X-CSRF-Token']).toBe('tok');
  });

  it('refreshes once on 401 and retries with the new CSRF token', async () => {
    const { fn, calls } = fakeFetch({
      '/me': [json(401, { error: 'unauthenticated' }), json(200, { ok: true })],
      '/auth/refresh': [json(200, { csrfToken: 'new', user: {} })],
    });
    const client = new ApiClient('http://api.test', fn);
    await expect(client.get('/me')).resolves.toEqual({ ok: true });
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/me', '/auth/refresh', '/me']);
  });

  it('shares one refresh between parallel requests', async () => {
    const { fn, calls } = fakeFetch({
      '/a': [json(401, {}), json(200, {})],
      '/b': [json(401, {}), json(200, {})],
      '/auth/refresh': [json(200, { csrfToken: 'n' })],
    });
    const client = new ApiClient('http://api.test', fn);
    await Promise.all([client.get('/a'), client.get('/b')]);
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
  });

  it('turns error bodies into ApiError with the code', async () => {
    const { fn } = fakeFetch({
      '/auth/login': [json(423, { error: 'account_locked', retryAfterSeconds: 120 })],
    });
    const client = new ApiClient('http://api.test', fn);
    const err = await client.post('/auth/login', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(errorMessage(err)).toBe('Too many failed attempts. Try again in 2 minutes.');
  });
});
