import { describe, expect, it } from 'vitest';
import { costPerCredit, creditCost, formatUsd, providerCost, tokensPerCredit } from './credits';

const model = {
  creditsPer1kInput: 1,
  creditsPer1kOutput: 5,
  multiplier: 1,
  costPer1mInputUsd: 3,
  costPer1mOutputUsd: 15,
};

describe('credits and provider cost', () => {
  it('charges like the API: rounded up, at least one credit', () => {
    expect(creditCost(model)).toBe(7); // 4 + 2.5, rounded up
    expect(creditCost(model, 10, 0)).toBe(1);
    expect(creditCost({ ...model, multiplier: 2 })).toBe(13);
  });

  it('shows how many tokens one credit buys', () => {
    expect(tokensPerCredit(model)).toEqual({ input: 1000, output: 200 });
    expect(tokensPerCredit({ ...model, creditsPer1kInput: 0 }).input).toBeNull();
  });

  it("works out the provider's cost per question and per credit", () => {
    expect(providerCost(model)).toBeCloseTo(0.0195); // 4,000 × $3/M + 500 × $15/M
    expect(costPerCredit(model)).toBeCloseTo(0.0195 / 7);
    expect(providerCost({ ...model, costPer1mOutputUsd: null })).toBeNull();
  });

  it('formats fractions of a cent', () => {
    expect(formatUsd(0.0195)).toBe('$0.0195');
    expect(formatUsd(12.5)).toBe('$12.50');
    expect(formatUsd(0.0000123)).toBe('$0.000012');
  });
});
