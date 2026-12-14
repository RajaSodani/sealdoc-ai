import { describe, expect, it } from 'vitest';
import { apiTarget, pick, REQUEST_HEADERS } from './forward';

describe('forwarding API calls', () => {
  it('keeps every request on the configured API', () => {
    expect(apiTarget('https://api.example.run.app/', ['documents', 'abc'], '?limit=5')).toBe(
      'https://api.example.run.app/documents/abc?limit=5',
    );
    const sneaky = apiTarget('https://api.example.run.app', ['@evil.com', 'x'], '');
    expect(new URL(sneaky).host).toBe('api.example.run.app');
    expect(new URL(apiTarget('https://api.example.run.app', ['a/b?c'], '')).pathname).toBe(
      '/a%2Fb%3Fc',
    );
  });

  it('passes only the headers the API needs', () => {
    const h = pick(
      new Headers({ cookie: 'sd_at=1', 'x-csrf-token': 't', host: 'web', 'x-nonce': 'n' }),
      REQUEST_HEADERS,
    );
    expect([...h.keys()].sort()).toEqual(['cookie', 'x-csrf-token']);
  });
});
