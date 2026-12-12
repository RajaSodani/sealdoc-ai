import { collection, ObjectId } from '@sealdoc/db';
import { must } from '@sealdoc/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpError } from '../http/errors';
import { signedInAgent, startHarness, type Harness } from '../test/harness';
import {
  creditCost,
  grantCredits,
  ledgerTotal,
  releaseCredits,
  reserveCredits,
  settleCredits,
} from './ledger';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

async function balanceOf(userId: ObjectId) {
  return must(await collection(h.t.db, 'users').findOne({ _id: userId })).credits;
}

const MODEL = { creditsPer1kInput: 1, creditsPer1kOutput: 4, multiplier: 1 };

describe('credits', () => {
  it('prices calls per 1,000 tokens, rounded up, at least 1', () => {
    expect(creditCost(MODEL, 1000, 1000)).toBe(5);
    expect(creditCost(MODEL, 10, 10)).toBe(1);
    expect(creditCost({ ...MODEL, multiplier: 2 }, 1500, 0)).toBe(3);
    expect(creditCost(MODEL, 0, 0)).toBe(0);
  });

  it('reserves, settles once, and keeps the ledger equal to the balance', async () => {
    const { userId: id } = await signedInAgent(h.app);
    const userId = new ObjectId(id);
    await reserveCredits(h.t.conn, userId, 30);
    expect(await balanceOf(userId)).toEqual({ balance: 100, reserved: 30 });

    const settle = {
      userId,
      reserved: 30,
      cost: 12,
      idempotencyKey: `message:${new ObjectId().toHexString()}`,
      ref: { kind: 'message' as const, id: new ObjectId() },
      model: 'gpt-6-luna',
      tokens: { input: 2000, output: 2500 },
      multiplier: 1,
    };
    expect(await settleCredits(h.t.conn, settle)).toBe(12);
    // A retried settle of the same charge records nothing.
    expect(await settleCredits(h.t.conn, settle)).toBeNull();
    expect(await balanceOf(userId)).toEqual({ balance: 88, reserved: 0 });
    expect(await ledgerTotal(h.t.conn, userId)).toBe(88);

    expect(
      await grantCredits(h.t.conn, {
        userId,
        amount: 50,
        type: 'admin_topup',
        actorId: null,
        note: 'test',
        idempotencyKey: 'topup-1',
      }),
    ).toBe(138);
    expect(await ledgerTotal(h.t.conn, userId)).toBe(138);
  });

  it('refuses a reservation the free balance cannot cover, with a clear error', async () => {
    const { userId: id } = await signedInAgent(h.app);
    const userId = new ObjectId(id);
    await reserveCredits(h.t.conn, userId, 80);
    const err = await reserveCredits(h.t.conn, userId, 30).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ status: 402, code: 'insufficient_credits' });
    await releaseCredits(h.t.conn, userId, 80);
    expect(await balanceOf(userId)).toEqual({ balance: 100, reserved: 0 });
  });

  it('parallel reservations never overspend', async () => {
    const { userId: id } = await signedInAgent(h.app);
    const userId = new ObjectId(id);
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => reserveCredits(h.t.conn, userId, 30)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect((await balanceOf(userId)).reserved).toBe(90);
  });

  it('lists enabled models with the default first', async () => {
    const { agent } = await signedInAgent(h.app);
    const res = await agent.get('/models').expect(200);
    expect(res.body.models[0]).toMatchObject({ id: 'gpt-6-luna', isDefault: true });
  });
});
