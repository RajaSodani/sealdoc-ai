import { describe, expect, it } from 'vitest';
import {
  CHAT_SCOPE_MAX_DOCUMENTS,
  ENCRYPTION_SEGMENT_BYTES,
  MAX_UPLOAD_BYTES,
  UPLOAD_PART_BYTES,
  healthResponse,
  healthResponseSchema,
} from './index';

describe('limits', () => {
  it('caps uploads at 100 MB', () => {
    expect(MAX_UPLOAD_BYTES).toBe(104_857_600);
  });

  it('splits upload parts into whole encryption segments', () => {
    expect(UPLOAD_PART_BYTES % ENCRYPTION_SEGMENT_BYTES).toBe(0);
  });

  it('caps a chat at 25 documents', () => {
    expect(CHAT_SCOPE_MAX_DOCUMENTS).toBe(25);
  });
});

describe('healthResponse', () => {
  it('builds a body that matches the schema', () => {
    const body = healthResponse('api', '0.0.0');
    expect(healthResponseSchema.parse(body)).toEqual({
      status: 'ok',
      service: 'api',
      version: '0.0.0',
    });
  });

  it('rejects an unknown service', () => {
    expect(
      healthResponseSchema.safeParse({ status: 'ok', service: 'web', version: '1' }).success,
    ).toBe(false);
  });
});
