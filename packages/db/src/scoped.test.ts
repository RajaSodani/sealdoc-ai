import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collection } from './collections';
import { ScopeViolationError, forUser, type UserScope } from './scoped';
import { newDocument, startTestDb, type TestDb } from './test-helpers';

let t: TestDb;
let alice: UserScope;
let bob: UserScope;
let bobDocId: ObjectId;

beforeAll(async () => {
  t = await startTestDb();
  alice = forUser(t.db, new ObjectId());
  bob = forUser(t.db, new ObjectId());
  await alice.documents.insertOne(newDocument({ sizeBytes: 1 }));
  bobDocId = (await bob.documents.insertOne(newDocument({ sizeBytes: 2 }))).insertedId;
});
afterAll(async () => {
  await t.stop();
});

describe('user scope: reads', () => {
  it("sees only the user's own rows", async () => {
    const mine = await alice.documents.find().toArray();
    expect(mine).toHaveLength(1);
    expect(mine[0]?.userId.equals(alice.userId)).toBe(true);
  });

  it("cannot read another user's record by its id", async () => {
    expect(await alice.documents.findOne({ _id: bobDocId })).toBeNull();
    expect(await bob.documents.findOne({ _id: bobDocId })).not.toBeNull();
  });

  it('ignores a userId smuggled into the filter', async () => {
    expect(await alice.documents.findOne({ userId: bob.userId })).toBeNull();
    expect(
      await alice.documents.countDocuments({ $or: [{ userId: bob.userId }, { sizeBytes: 2 }] }),
    ).toBe(0);
  });

  it('refuses server-side JavaScript in filters', () => {
    expect(() => alice.documents.find({ $where: 'true' } as never)).toThrow(ScopeViolationError);
    expect(() =>
      alice.documents.find({ $expr: { $function: { body: 'x', args: [], lang: 'js' } } } as never),
    ).toThrow(ScopeViolationError);
  });

  it('starts every aggregation with the user filter and blocks cross-collection stages', async () => {
    const rows = await alice.documents
      .aggregate([{ $group: { _id: null, n: { $sum: 1 } } }])
      .toArray();
    expect(rows[0]?.n).toBe(1);
    expect(() =>
      alice.documents.aggregate([{ $lookup: { from: 'documents', pipeline: [], as: 'all' } }]),
    ).toThrow(ScopeViolationError);
    expect(() => alice.documents.aggregate([{ $unionWith: 'documents' }])).toThrow(
      ScopeViolationError,
    );
    expect(() => alice.documents.aggregate([{ $out: 'stolen' }])).toThrow(ScopeViolationError);
  });
});

describe('user scope: writes', () => {
  it('stamps inserts with the owner, whatever the caller passes', async () => {
    const forged = { ...newDocument(), userId: bob.userId } as never;
    const { insertedId } = await alice.documents.insertOne(forged);
    const row = await collection(t.db, 'documents').findOne({ _id: insertedId });
    expect(row?.userId.equals(alice.userId)).toBe(true);
    await alice.documents.deleteOne({ _id: insertedId });
  });

  it("cannot update or delete another user's record", async () => {
    const update = await alice.documents.updateOne(
      { _id: bobDocId },
      { $set: { status: 'failed' } },
    );
    expect(update.matchedCount).toBe(0);
    const del = await alice.documents.deleteMany({ _id: bobDocId });
    expect(del.deletedCount).toBe(0);
    expect((await bob.documents.findOne({ _id: bobDocId }))?.status).toBe('uploading');
  });

  it('never upserts, so an update cannot create a row for someone else', async () => {
    const res = await alice.documents.updateOne(
      { _id: new ObjectId() },
      { $set: { status: 'ready' } },
      { upsert: true },
    );
    expect(res.upsertedCount).toBe(0);
  });

  it('refuses to change the owner of a record', () => {
    expect(() => alice.documents.updateOne({}, { $set: { userId: bob.userId } })).toThrow(
      ScopeViolationError,
    );
    expect(() => alice.documents.updateMany({}, { $unset: { userId: '' } } as never)).toThrow(
      ScopeViolationError,
    );
    expect(() => alice.documents.updateOne({}, { $rename: { status: 'userId' } } as never)).toThrow(
      ScopeViolationError,
    );
    expect(() =>
      alice.documents.updateOne({}, [{ $set: { userId: bob.userId } }] as never),
    ).toThrow(ScopeViolationError);
  });

  it('updates the user’s own record', async () => {
    const updated = await alice.documents.findOneAndUpdate({}, { $set: { status: 'queued' } });
    expect(updated?.status).toBe('queued');
  });
});

describe('self record', () => {
  it('only addresses the signed-in user', async () => {
    const users = collection(t.db, 'users');
    await users.insertOne({ _id: bob.userId, email: 'bob@example.com' } as never);
    expect(await alice.self.get()).toBeNull();
    expect((await bob.self.get())?.email).toBe('bob@example.com');
  });
});
