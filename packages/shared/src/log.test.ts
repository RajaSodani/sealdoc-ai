import { describe, expect, it } from 'vitest';
import { createLogger, redact } from './log';

describe('logger', () => {
  it('writes one JSON line in the Cloud Logging shape', () => {
    const lines: string[] = [];
    createLogger('api', 'info', (l) => lines.push(l)).info('started', { port: 4000 });
    const entry = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(entry).toMatchObject({
      severity: 'INFO',
      message: 'started',
      service: 'api',
      port: 4000,
    });
  });

  it('drops entries below the level', () => {
    const lines: string[] = [];
    const log = createLogger('api', 'warn', (l) => lines.push(l));
    log.info('hidden');
    log.error('shown');
    expect(lines).toHaveLength(1);
  });

  it('redacts secret-looking fields at any depth and never prints error messages', () => {
    const out = JSON.stringify(
      redact({
        password: 'hunter2hunter2',
        nested: { refreshToken: 'abc', mongoUri: 'mongodb+srv://u:p@h', ok: 1 },
        headers: { Authorization: 'Bearer x', cookie: 'sd_at=1' },
        err: new Error('failed for jane@example.com'),
      }),
    );
    for (const leaked of ['hunter2', 'abc', 'u:p@h', 'Bearer', 'sd_at', 'jane@'])
      expect(out).not.toContain(leaked);
    expect(out).toContain('"ok":1');
  });
});
