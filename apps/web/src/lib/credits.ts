/** A model's prices, as the admin console edits them. */
export interface ModelPrices {
  creditsPer1kInput: number;
  creditsPer1kOutput: number;
  multiplier: number;
  /** The provider's own price, US dollars per million tokens; null when not entered. */
  costPer1mInputUsd: number | null;
  costPer1mOutputUsd: number | null;
}

/** The token counts of a typical question: the retrieved passages, history and answer. */
export const TYPICAL = { input: 4000, output: 500 };

/** Credits a request costs, by the same rule as the API: at least 1, rounded up. */
export function creditCost(
  m: Pick<ModelPrices, 'creditsPer1kInput' | 'creditsPer1kOutput' | 'multiplier'>,
  input = TYPICAL.input,
  output = TYPICAL.output,
): number {
  const raw = (input / 1000) * m.creditsPer1kInput + (output / 1000) * m.creditsPer1kOutput;
  return Math.max(input + output > 0 ? 1 : 0, Math.ceil(raw * m.multiplier));
}

/** What the provider charges for a request, in US dollars, or null if its prices are unknown. */
export function providerCost(
  m: Pick<ModelPrices, 'costPer1mInputUsd' | 'costPer1mOutputUsd'>,
  input = TYPICAL.input,
  output = TYPICAL.output,
): number | null {
  if (m.costPer1mInputUsd === null || m.costPer1mOutputUsd === null) return null;
  return (input / 1e6) * m.costPer1mInputUsd + (output / 1e6) * m.costPer1mOutputUsd;
}

/** Tokens one credit pays for, read and written, before rounding; null when free. */
export function tokensPerCredit(
  m: Pick<ModelPrices, 'creditsPer1kInput' | 'creditsPer1kOutput' | 'multiplier'>,
): { input: number | null; output: number | null } {
  const per = (price: number) =>
    price * m.multiplier > 0 ? Math.floor(1000 / (price * m.multiplier)) : null;
  return { input: per(m.creditsPer1kInput), output: per(m.creditsPer1kOutput) };
}

/** What one credit costs in provider fees, for a typical question; null if unknown. */
export function costPerCredit(m: ModelPrices): number | null {
  const cost = providerCost(m);
  return cost === null ? null : cost / creditCost(m);
}

/** US dollars with enough decimals for fractions of a cent. */
export function formatUsd(v: number): string {
  if (v === 0) return '$0';
  return `$${v.toFixed(v >= 0.1 ? 2 : v >= 0.001 ? 4 : 6)}`;
}
