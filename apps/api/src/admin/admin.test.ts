import { randomUUID } from 'node:crypto';
import { collection, ObjectId } from '@sealdoc/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  makeReady,
  send,
  signedInAgent,
  startHarness,
  uniqueEmail,
  uploadText,
  type Agent,
  type Harness,
} from '../test/harness';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

async function adminAgent(): Promise<Agent> {
  const a = await signedInAgent(h.app, uniqueEmail('admin'));
  await collection(h.t.db, 'users').updateOne(
    { _id: new ObjectId(a.userId) },
    { $set: { role: 'admin' } },
  );
  return a;
}

const SECRET = 'Confidential salary of Jordan Lee is 91,500';

describe('admin console', () => {
  it('lists users with totals, suspends, changes roles and tops up credits', async () => {
    const admin = await adminAgent();
    const user = await signedInAgent(h.app);
    await uploadText(user, `${SECRET}\n`, 'payroll-secret.txt');

    const list = await admin.agent.get('/admin/users').query({ search: user.email }).expect(200);
    expect(list.body.users[0]).toMatchObject({ id: user.userId, documents: 1, status: 'active' });

    const requestId = randomUUID();
    const top = await send(admin, 'post', `/admin/users/${user.userId}/credits`)
      .send({ amount: 250, note: 'pilot', requestId })
      .expect(201);
    expect(top.body).toEqual({ balance: 350, ledgerTotal: 350 });
    // A retried top-up with the same request id is not counted twice.
    await send(admin, 'post', `/admin/users/${user.userId}/credits`)
      .send({ amount: 250, requestId })
      .expect(409);

    await send(admin, 'patch', `/admin/users/${user.userId}`)
      .send({ status: 'suspended' })
      .expect(200);
    await user.agent.get('/me').expect(401);
    await send(admin, 'patch', `/admin/users/${user.userId}`)
      .send({ status: 'active', role: 'admin' })
      .expect(200);
    await send(admin, 'patch', `/admin/users/${admin.userId}`).send({ role: 'user' }).expect(400);

    // The promoted user is now an admin: no suspension, demotion or reset link for them.
    for (const body of [{ status: 'suspended' }, { role: 'user' }]) {
      const res = await send(admin, 'patch', `/admin/users/${user.userId}`).send(body).expect(403);
      expect(res.body.error).toBe('admin_protected');
    }
    const link = await send(admin, 'post', `/admin/users/${user.userId}/reset-link`).expect(403);
    expect(link.body.error).toBe('admin_protected');
    const still = await admin.agent.get('/admin/users').query({ search: user.email }).expect(200);
    expect(still.body.users[0]).toMatchObject({ role: 'admin', status: 'active' });
    await user.agent.get('/me').expect(200);

    const audit = await admin.agent
      .get('/admin/audit')
      .query({ targetId: user.userId })
      .expect(200);
    expect(audit.body.entries.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['admin.credit_topup', 'admin.user_updated']),
    );
  });

  it('changes model prices and the default', async () => {
    const admin = await adminAgent();
    await send(admin, 'patch', '/admin/models/claude-sonnet-5-5')
      .send({ isDefault: true, creditsPer1kOutput: 6 })
      .expect(200);
    const models = (await admin.agent.get('/admin/models').expect(200)).body.models;
    expect(
      models.filter((m: { isDefault: boolean }) => m.isDefault).map((m: { id: string }) => m.id),
    ).toEqual(['claude-sonnet-5-5']);
    await send(admin, 'patch', '/admin/models/claude-sonnet-5-5')
      .send({ enabled: false })
      .expect(400);
    await send(admin, 'patch', '/admin/models/gpt-6-luna').send({ isDefault: true }).expect(200);
  });

  it("stores the provider's own price per million tokens, and can clear it", async () => {
    const admin = await adminAgent();
    const costOf = async () =>
      (
        (await admin.agent.get('/admin/models').expect(200)).body.models as {
          id: string;
          costPer1mInputUsd: number | null;
          costPer1mOutputUsd: number | null;
        }[]
      ).find((m) => m.id === 'gpt-6-luna');
    expect(await costOf()).toMatchObject({ costPer1mInputUsd: null, costPer1mOutputUsd: null });
    await send(admin, 'patch', '/admin/models/gpt-6-luna')
      .send({ costPer1mInputUsd: 1.25, costPer1mOutputUsd: 10 })
      .expect(200);
    expect(await costOf()).toMatchObject({ costPer1mInputUsd: 1.25, costPer1mOutputUsd: 10 });
    await send(admin, 'patch', '/admin/models/gpt-6-luna')
      .send({ costPer1mInputUsd: -1 })
      .expect(400);
    await send(admin, 'patch', '/admin/models/gpt-6-luna')
      .send({ costPer1mInputUsd: null, costPer1mOutputUsd: null })
      .expect(200);
    expect(await costOf()).toMatchObject({ costPer1mInputUsd: null, costPer1mOutputUsd: null });
  });

  it('no admin route returns document or chat content', async () => {
    const admin = await adminAgent();
    const user = await signedInAgent(h.app);
    const id = await uploadText(user, `${SECRET}\n`, 'payroll-secret.txt');
    await makeReady(h, user.userId, id, SECRET);
    const conv = (
      await send(user, 'post', '/conversations')
        .send({ documentIds: [id] })
        .expect(201)
    ).body.conversation;
    await send(user, 'post', `/conversations/${conv.id}/messages`).send({
      content: 'What is Jordan paid?',
    });

    const bodies = await Promise.all(
      ['/admin/users', '/admin/usage', '/admin/models', '/admin/audit'].map(async (p) =>
        JSON.stringify((await admin.agent.get(p).expect(200)).body),
      ),
    );
    for (const body of bodies) {
      for (const needle of ['Jordan', '91,500', 'payroll-secret', 'salary', 'What is Jordan']) {
        expect(body).not.toContain(needle);
      }
    }
    const usage = JSON.parse(bodies[1] ?? '{}');
    expect(usage.answers).toBeGreaterThanOrEqual(1);
    // Non-admins are refused.
    await user.agent.get('/admin/users').expect(403);
  });
});
