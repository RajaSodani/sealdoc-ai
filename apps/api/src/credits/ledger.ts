import { MongoServerError } from 'mongodb';
import {
  collection,
  ObjectId,
  type AiModelDoc,
  type CreditTransactionDoc,
  type MongoConnection,
} from '@sealdoc/db';
import { HttpError } from '../http/errors';

/** Credits a request costs for a model: per 1,000 tokens, times the model's multiplier, rounded up. */
export function creditCost(
  model: Pick<AiModelDoc, 'creditsPer1kInput' | 'creditsPer1kOutput' | 'multiplier'>,
  inputTokens: number,
  outputTokens: number,
): number {
  const raw =
    (inputTokens / 1000) * model.creditsPer1kInput +
    (outputTokens / 1000) * model.creditsPer1kOutput;
  return Math.max(inputTokens + outputTokens > 0 ? 1 : 0, Math.ceil(raw * model.multiplier));
}

/**
 * Sets aside credits before a model call so two chats at once cannot overspend. Fails with
 * 402 insufficient_credits when the free balance (balance minus reserved) is too small.
 */
export async function reserveCredits(
  mongo: MongoConnection,
  userId: ObjectId,
  amount: number,
): Promise<void> {
  const users = collection(mongo.db, 'users');
  const res = await users.updateOne(
    {
      _id: userId,
      $expr: { $gte: [{ $subtract: ['$credits.balance', '$credits.reserved'] }, amount] },
    },
    { $inc: { 'credits.reserved': amount } },
  );
  if (res.modifiedCount === 1) return;
  const user = await users.findOne({ _id: userId }, { projection: { credits: 1 } });
  const available = user ? Math.max(0, user.credits.balance - user.credits.reserved) : 0;
  throw new HttpError(402, 'insufficient_credits', { needed: amount, available });
}

/** Gives back a reservation when the model call failed before any usage. */
export async function releaseCredits(
  mongo: MongoConnection,
  userId: ObjectId,
  amount: number,
): Promise<void> {
  await collection(mongo.db, 'users').updateOne(
    { _id: userId },
    { $inc: { 'credits.reserved': -amount } },
  );
}

export interface Settlement {
  userId: ObjectId;
  reserved: number;
  /** What the call actually cost. More than the free balance is capped to it. */
  cost: number;
  /** Unique per charge, e.g. message:<id>: a retried settle is never counted twice. */
  idempotencyKey: string;
  ref: CreditTransactionDoc['ref'];
  model: string;
  tokens: { input: number; output: number };
  multiplier: number;
}

/**
 * Charges for a finished call and frees its reservation, in one transaction with the ledger
 * row. Returns the amount charged, or null when this charge was already recorded.
 */
export async function settleCredits(mongo: MongoConnection, s: Settlement): Promise<number | null> {
  const session = mongo.client.startSession();
  const users = collection(mongo.db, 'users');
  try {
    let charged: number | null = null;
    await session.withTransaction(async () => {
      const done = await collection(mongo.db, 'creditTransactions').findOne(
        { idempotencyKey: s.idempotencyKey },
        { session, projection: { _id: 1 } },
      );
      if (done) {
        charged = null;
        return;
      }
      const user = await users.findOne({ _id: s.userId }, { session, projection: { credits: 1 } });
      if (!user) throw new Error('user not found');
      const othersReserved = Math.max(0, user.credits.reserved - s.reserved);
      const amount = Math.max(0, Math.min(s.cost, user.credits.balance - othersReserved));
      const after = user.credits.balance - amount;
      await users.updateOne(
        { _id: s.userId },
        { $set: { 'credits.balance': after }, $inc: { 'credits.reserved': -s.reserved } },
        { session },
      );
      await collection(mongo.db, 'creditTransactions').insertOne(
        {
          _id: new ObjectId(),
          userId: s.userId,
          type: 'usage',
          amount: -amount,
          balanceAfter: after,
          ref: s.ref,
          model: s.model,
          tokens: s.tokens,
          multiplier: s.multiplier,
          actorId: null,
          note: null,
          idempotencyKey: s.idempotencyKey,
          createdAt: new Date(),
        },
        { session },
      );
      charged = amount;
    });
    return charged;
  } catch (err) {
    // A concurrent settle of the same charge won the race.
    if (err instanceof MongoServerError && err.code === 11000) return null;
    throw err;
  } finally {
    await session.endSession();
  }
}

/** Adds (or with a negative amount, removes) credits: admin top-ups and adjustments. */
export async function grantCredits(
  mongo: MongoConnection,
  g: {
    userId: ObjectId;
    amount: number;
    type: 'admin_topup' | 'adjustment' | 'refund';
    actorId: ObjectId | null;
    note: string | null;
    idempotencyKey: string;
  },
): Promise<number | null> {
  const session = mongo.client.startSession();
  const users = collection(mongo.db, 'users');
  try {
    let balance: number | null = null;
    await session.withTransaction(async () => {
      const user = await users.findOneAndUpdate(
        { _id: g.userId },
        { $inc: { 'credits.balance': g.amount } },
        { session, returnDocument: 'after', projection: { credits: 1 } },
      );
      if (!user) throw new HttpError(404, 'not_found');
      if (user.credits.balance < 0) throw new HttpError(409, 'balance_would_be_negative');
      await collection(mongo.db, 'creditTransactions').insertOne(
        {
          _id: new ObjectId(),
          userId: g.userId,
          type: g.type,
          amount: g.amount,
          balanceAfter: user.credits.balance,
          ref: { kind: 'admin', id: g.actorId },
          model: null,
          tokens: null,
          multiplier: null,
          actorId: g.actorId,
          note: g.note,
          idempotencyKey: g.idempotencyKey,
          createdAt: new Date(),
        },
        { session },
      );
      balance = user.credits.balance;
    });
    return balance;
  } catch (err) {
    if (err instanceof MongoServerError && err.code === 11000) return null;
    throw err;
  } finally {
    await session.endSession();
  }
}

/** Sum of a user's ledger: always equals their balance. Used by tests and the admin check. */
export async function ledgerTotal(mongo: MongoConnection, userId: ObjectId): Promise<number> {
  const [row] = await collection(mongo.db, 'creditTransactions')
    .aggregate<{ total: number }>([
      { $match: { userId } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ])
    .toArray();
  return row?.total ?? 0;
}

/** Enabled models, default first. */
export async function enabledModels(mongo: MongoConnection): Promise<AiModelDoc[]> {
  return collection(mongo.db, 'aiModels')
    .find({ enabled: true })
    .sort({ isDefault: -1, displayName: 1 })
    .toArray();
}

/**
 * The model every answer uses: the one the admin marked default. If that one is off,
 * the first enabled model, so chat keeps working while an admin fixes the setting.
 */
export async function defaultModel(mongo: MongoConnection): Promise<AiModelDoc> {
  const models = collection(mongo.db, 'aiModels');
  const model =
    (await models.findOne({ isDefault: true, enabled: true })) ??
    (await models.findOne({ enabled: true }, { sort: { _id: 1 } }));
  if (!model) throw new HttpError(503, 'model_unavailable');
  return model;
}

export async function findModel(mongo: MongoConnection, id: string): Promise<AiModelDoc> {
  const model = await collection(mongo.db, 'aiModels').findOne({ _id: id, enabled: true });
  if (!model) throw new HttpError(400, 'unknown_model');
  return model;
}
