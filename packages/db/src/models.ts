import type { Db } from 'mongodb';
import { collection } from './collections';
import type { AiModelDoc } from './types';

/**
 * The starting model catalogue. Prices are PLACEHOLDERS: set real credit prices and
 * multipliers in the admin console before launch, and enter each provider's own price
 * there so the console can show what a credit costs. Seeding never overwrites a model an
 * admin has changed; it only adds missing ones.
 */
export const SEED_MODELS: AiModelDoc[] = [
  {
    _id: 'gpt-6-luna',
    provider: 'openai',
    displayName: 'GPT-6 Luna',
    multiplier: 1,
    creditsPer1kInput: 1,
    creditsPer1kOutput: 4,
    costPer1mInputUsd: null,
    costPer1mOutputUsd: null,
    contextWindow: 400_000,
    supportsVision: true,
    isDefault: true,
    enabled: true,
  },
  {
    _id: 'claude-sonnet-5-5',
    provider: 'anthropic',
    displayName: 'Claude Sonnet 5.5',
    multiplier: 1,
    creditsPer1kInput: 1,
    creditsPer1kOutput: 5,
    costPer1mInputUsd: null,
    costPer1mOutputUsd: null,
    contextWindow: 200_000,
    supportsVision: true,
    isDefault: false,
    enabled: true,
  },
];

export async function seedModels(db: Db): Promise<void> {
  const models = collection(db, 'aiModels');
  for (const { _id, ...fields } of SEED_MODELS) {
    await models.updateOne({ _id }, { $setOnInsert: fields }, { upsert: true });
  }
}
