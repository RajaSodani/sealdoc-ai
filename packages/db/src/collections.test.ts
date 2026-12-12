import { Binary, ObjectId } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  COLLECTIONS,
  INDEXES,
  USER_OWNED,
  collection,
  ensureIndexes,
  type CollectionName,
} from './collections';
import { newDocument, startTestDb, type TestDb } from './test-helpers';
import type { UserDoc } from './types';

let t: TestDb;
beforeAll(async () => {
  t = await startTestDb();
});
afterAll(async () => {
  await t.stop();
});

function newUser(email: string): UserDoc {
  const now = new Date();
  return {
    _id: new ObjectId(),
    email,
    passwordHash: '$argon2id$placeholder',
    emailVerifiedAt: null,
    role: 'user',
    status: 'active',
    credits: { balance: 0, reserved: 0 },
    keys: { wrappedUserKey: new Binary(Buffer.alloc(40)), kekId: 'local', keyVersion: 1 },
    labels: [],
    security: { failedLogins: 0, lockedUntil: null, mfa: { enabled: false } },
    preferences: { defaultModel: 'gpt-6-luna' },
    lastLoginAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe('ensureIndexes', () => {
  it('creates the 11 collections plus the GridFS bucket', async () => {
    const names = (await t.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    for (const name of Object.values(COLLECTIONS)) expect(names).toContain(name);
    expect(names).toContain('documentFiles.files');
  });

  it('creates every declared index', async () => {
    for (const name of Object.keys(INDEXES) as CollectionName[]) {
      const actual = (await t.db.collection(COLLECTIONS[name]).indexes()).map((i) => i.name);
      for (const index of INDEXES[name])
        expect(actual, `${name}.${index.name}`).toContain(index.name);
    }
  });

  it('is safe to run again', async () => {
    await expect(ensureIndexes(t.db)).resolves.toBeUndefined();
  });

  it('expires auth tokens and audit logs automatically', async () => {
    const tokenTtl = (await t.db.collection('authTokens').indexes()).find(
      (i) => i.name === 'expiresAt_ttl',
    );
    expect(tokenTtl?.expireAfterSeconds).toBe(0);
    const auditTtl = (await t.db.collection('auditLogs').indexes()).find(
      (i) => i.name === 'createdAt_ttl',
    );
    expect(auditTtl?.expireAfterSeconds).toBe(365 * 24 * 60 * 60);
  });
});

describe('constraints', () => {
  it('rejects a second account with the same email', async () => {
    const users = collection(t.db, 'users');
    await users.insertOne(newUser('dup@example.com'));
    await expect(users.insertOne(newUser('dup@example.com'))).rejects.toMatchObject({
      code: 11000,
    });
  });

  it('rejects a reused idempotency key, so a charge is never recorded twice', async () => {
    const ledger = collection(t.db, 'creditTransactions');
    const row = {
      userId: new ObjectId(),
      type: 'usage' as const,
      amount: -5,
      balanceAfter: 95,
      ref: null,
      model: 'gpt-6-luna',
      tokens: { input: 100, output: 50 },
      multiplier: 1,
      actorId: null,
      note: null,
      idempotencyKey: 'msg-1',
      createdAt: new Date(),
    };
    await ledger.insertOne({ ...row, _id: new ObjectId() });
    await expect(ledger.insertOne({ ...row, _id: new ObjectId() })).rejects.toMatchObject({
      code: 11000,
    });
  });

  it.each(USER_OWNED)('MongoDB itself rejects a %s row without userId', async (name) => {
    await expect(
      t.db.collection(COLLECTIONS[name]).insertOne({ note: 'orphan' }),
    ).rejects.toMatchObject({
      code: 121,
    });
  });

  it('rejects a userId that is not an ObjectId', async () => {
    const bad = { ...newDocument(), userId: 'someone-else' };
    await expect(t.db.collection('documents').insertOne(bad)).rejects.toMatchObject({ code: 121 });
  });
});

describe('assertReplicaSet', () => {
  it('accepts the replica set the tests run on', async () => {
    const { assertReplicaSet } = await import('./client');
    const { startTestDb } = await import('./test-helpers');
    const t = await startTestDb();
    await expect(assertReplicaSet(t.db)).resolves.toBeUndefined();
    await t.stop();
  });
});
