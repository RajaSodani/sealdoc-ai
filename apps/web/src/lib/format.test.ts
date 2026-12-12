import { describe, expect, it } from 'vitest';
import { formatBytes } from './format';

describe('formatBytes', () => {
  it('formats whole units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(100 * 1024 * 1024)).toBe('100 MB');
  });

  it('rounds to one decimal place', () => {
    expect(formatBytes(1536)).toBe('1.5 KB');
  });

  it('rejects negative or non-finite input', () => {
    expect(() => formatBytes(-1)).toThrow(RangeError);
    expect(() => formatBytes(Number.NaN)).toThrow(RangeError);
  });
});
