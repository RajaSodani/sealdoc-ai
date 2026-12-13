import { collection, ObjectId } from '@sealdoc/db';
import { MAX_EDIT_BYTES } from '@sealdoc/shared';
import { must } from '@sealdoc/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProviderError } from '@sealdoc/ai';
import { ledgerTotal } from '../credits/ledger';
import {
  makeReady,
  send,
  signedInAgent,
  sseEvents,
  startHarness,
  uploadText,
  type Agent,
  type Harness,
} from '../test/harness';
import { applyChanges, EditError } from './edits';
import { checkCitations, cleanTitle } from './prompt';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

const LEASE = [
  '<!-- page: 1 -->',
  '# Lease',
  'The tenant is Alex Morgan.',
  ...Array.from({ length: 12 }, (_, i) =>
    `Clause ${i + 1}: the property is let furnished and kept in good repair by the landlord.`.repeat(
      3,
    ),
  ),
  '<!-- page: 2 -->',
  '## Deposit',
  'The deposit is 1,200 pounds, returned within 30 days of the end of the tenancy.',
].join('\n\n');

const RECIPES = '<!-- page: 1 -->\n\n# Recipes\n\nBake the bread for 40 minutes at 220 degrees.';

async function readyDoc(a: Agent, text: string, name: string) {
  const id = await uploadText(a, text, name);
  const versionId = await makeReady(h, a.userId, id, text);
  return { id, versionId };
}

async function ask(a: Agent, convId: string, content: string, extra: Record<string, unknown> = {}) {
  const res = await send(a, 'post', `/conversations/${convId}/messages`)
    .send({ content, ...extra })
    .buffer(true)
    .parse((r, cb) => {
      let body = '';
      r.on('data', (c: Buffer) => (body += c.toString()));
      r.on('end', () => cb(null, body));
    });
  return {
    status: res.status,
    events: res.status === 200 ? sseEvents(res.body as string) : [],
    res,
  };
}

describe('chat', () => {
  it('answers with citations to the right page, streamed, encrypted at rest, and charged once', async () => {
    const a = await signedInAgent(h.app);
    const lease = await readyDoc(a, LEASE, 'lease.md');
    const conv = (
      await send(a, 'post', '/conversations')
        .send({ documentIds: [lease.id] })
        .expect(201)
    ).body.conversation;

    const { status, events } = await ask(a, conv.id, 'How much is the deposit?');
    expect(status).toBe(200);
    expect(events[0]?.event).toBe('start');
    expect(events.some((e) => e.event === 'delta')).toBe(true);
    const done = must(events.find((e) => e.event === 'done')).data.message as {
      content: string;
      citations: { documentId: string; page: number }[];
      creditsCharged: number;
    };
    expect(done.content).toContain('[1]');
    expect(done.citations[0]).toMatchObject({ documentId: lease.id, page: 2 });
    expect(done.creditsCharged).toBeGreaterThan(0);

    const stored = await collection(h.t.db, 'messages')
      .find({ conversationId: new ObjectId(conv.id) })
      .toArray();
    expect(stored).toHaveLength(2);
    expect(JSON.stringify(stored)).not.toContain('deposit');
    const userId = new ObjectId(a.userId);
    const user = must(await collection(h.t.db, 'users').findOne({ _id: userId }));
    expect(user.credits.reserved).toBe(0);
    expect(await ledgerTotal(h.t.conn, userId)).toBe(user.credits.balance);

    // The cited passage opens for its owner only.
    const cited = done.citations[0] as { documentId: string; chunkId?: string };
    const passage = (
      await a.agent.get(`/documents/${lease.id}/passages/${String(cited.chunkId)}`).expect(200)
    ).body.passage;
    expect(passage).toMatchObject({ documentId: lease.id, title: 'lease', current: true });
    expect(passage.text).toContain('1,200 pounds');
    expect(passage.text).not.toContain('<!-- page');
    const other = await signedInAgent(h.app);
    await other.agent.get(`/documents/${lease.id}/passages/${String(cited.chunkId)}`).expect(404);
    await a.agent
      .get(`/documents/${lease.id}/passages/${new ObjectId().toHexString()}`)
      .expect(404);

    const read = (await a.agent.get(`/conversations/${conv.id}`).expect(200)).body;
    expect(read.conversation.title).toBe('Deposit'); // named by the (offline) model
    expect(read.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
  });

  it('never uses a document outside the scope, not even by @mention', async () => {
    const a = await signedInAgent(h.app);
    const lease = await readyDoc(a, LEASE, 'lease.md');
    const recipes = await readyDoc(a, RECIPES, 'recipes.md');
    const conv = (
      await send(a, 'post', '/conversations')
        .send({ documentIds: [recipes.id] })
        .expect(201)
    ).body.conversation;
    const { events } = await ask(a, conv.id, 'What is the deposit for the lease?');
    const msg = must(events.find((e) => e.event === 'done')).data.message as {
      citations: { documentId: string }[];
    };
    expect(msg.citations.every((c) => c.documentId === recipes.id)).toBe(true);

    const out = await ask(a, conv.id, 'Look at the lease', { mentionedDocumentIds: [lease.id] });
    expect(out.status).toBe(400);

    // Another user's document cannot even be put in a scope.
    const b = await signedInAgent(h.app);
    await send(b, 'post', '/conversations')
      .send({ documentIds: [lease.id] })
      .expect(404);
    await b.agent.get(`/conversations/${conv.id}`).expect(404);
  });

  it('refuses a question with a clear error when credits run out, and keeps nothing', async () => {
    const a = await signedInAgent(h.app);
    const lease = await readyDoc(a, LEASE, 'lease.md');
    await collection(h.t.db, 'users').updateOne(
      { _id: new ObjectId(a.userId) },
      { $set: { 'credits.balance': 0 } },
    );
    const conv = (
      await send(a, 'post', '/conversations')
        .send({ documentIds: [lease.id] })
        .expect(201)
    ).body.conversation;
    const out = await ask(a, conv.id, 'Deposit?');
    expect(out.status).toBe(402);
    expect(JSON.parse(out.res.body as string)).toMatchObject({ error: 'insufficient_credits' });
    expect(
      await collection(h.t.db, 'messages').countDocuments({
        conversationId: new ObjectId(conv.id),
      }),
    ).toBe(0);
  });

  it('regenerates an answer as a new variant, always with the admin default model', async () => {
    const a = await signedInAgent(h.app);
    const lease = await readyDoc(a, LEASE, 'lease.md');
    const conv = (
      await send(a, 'post', '/conversations')
        .send({ documentIds: [lease.id] })
        .expect(201)
    ).body.conversation;
    const first = must(
      (await ask(a, conv.id, 'Who is the tenant?')).events.find((e) => e.event === 'done'),
    );
    const firstId = (first.data.message as { id: string }).id;
    expect((first.data.message as { model: string }).model).toBe('gpt-6-luna');

    // Users cannot choose a model.
    await send(a, 'post', `/conversations/${conv.id}/messages/${firstId}/regenerate`)
      .send({ model: 'claude-sonnet-5-5' })
      .expect(400);
    await send(a, 'post', `/conversations/${conv.id}/messages`)
      .send({ content: 'Hi', model: 'claude-sonnet-5-5' })
      .expect(400);

    // The admin switches the default; the next answer follows it.
    const models = collection(h.t.db, 'aiModels');
    await models.updateMany({}, { $set: { isDefault: false } });
    await models.updateOne({ _id: 'claude-sonnet-5-5' }, { $set: { isDefault: true } });
    h.ctx.ai.fake.script = { text: 'The tenant is Alex Morgan [S1].' };
    const res = await send(a, 'post', `/conversations/${conv.id}/messages/${firstId}/regenerate`)
      .send({})
      .buffer(true)
      .parse((r, cb) => {
        let body = '';
        r.on('data', (c: Buffer) => (body += c.toString()));
        r.on('end', () => cb(null, body));
      })
      .expect(200);
    const again = must(sseEvents(res.body as string).find((e) => e.event === 'done')).data
      .message as {
      regeneratedFromId: string;
      variant: number;
      model: string;
      content: string;
    };
    expect(again).toMatchObject({
      regeneratedFromId: firstId,
      variant: 2,
      model: 'claude-sonnet-5-5',
    });
    expect(again.content).toBe('The tenant is Alex Morgan [1].');
    await models.updateMany({}, { $set: { isDefault: false } });
    await models.updateOne({ _id: 'gpt-6-luna' }, { $set: { isDefault: true } });
  });

  it('accepts an edit proposal as a new version; a proposal on a changed document is stale', async () => {
    const a = await signedInAgent(h.app);
    const lease = await readyDoc(a, LEASE, 'lease.md');
    const conv = (
      await send(a, 'post', '/conversations')
        .send({ documentIds: [lease.id] })
        .expect(201)
    ).body.conversation;
    const propose = (after: string) => {
      h.ctx.ai.fake.script = {
        text: 'Here is the change.',
        tool: {
          name: 'propose_edit',
          arguments: {
            document: 'D1',
            summary: 'Raise deposit',
            changes: [{ before: '1,200 pounds', after }],
          },
        },
      };
    };
    propose('1,500 pounds');
    const one = await ask(a, conv.id, 'Change the deposit to 1,500');
    expect(one.events.some((e) => e.event === 'proposal')).toBe(true);
    const m1 = must(one.events.find((e) => e.event === 'done')).data.message as {
      id: string;
      proposal: { status: string; changes: { before: string; after: string }[] };
    };
    expect(m1.proposal).toMatchObject({
      status: 'pending',
      changes: [{ before: '1,200 pounds', after: '1,500 pounds' }],
    });

    propose('1,800 pounds');
    const two = await ask(a, conv.id, 'Or make it 1,800');
    const m2 = must(two.events.find((e) => e.event === 'done')).data.message as { id: string };

    const accepted = await send(
      a,
      'post',
      `/conversations/${conv.id}/messages/${m1.id}/proposal/accept`,
    ).expect(200);
    expect(accepted.body).toMatchObject({ status: 'accepted', versionNo: 2 });
    const content = await a.agent.get(`/documents/${lease.id}/content`).expect(200);
    expect(content.text).toContain('1,500 pounds');
    expect(content.headers['x-version-no']).toBe('2');
    expect(h.jobs.jobs.some((j) => j.type === 'reindex')).toBe(true);

    // The second proposal was made against version 1, which is no longer current.
    const view = (await a.agent.get(`/conversations/${conv.id}`).expect(200)).body.messages;
    expect(view.find((m: { id: string }) => m.id === m2.id).proposal.status).toBe('stale');
    await send(a, 'post', `/conversations/${conv.id}/messages/${m2.id}/proposal/accept`).expect(
      409,
    );
    await send(a, 'post', `/conversations/${conv.id}/messages/${m1.id}/proposal/accept`).expect(
      409,
    );

    const versions = (await a.agent.get(`/documents/${lease.id}/versions`).expect(200)).body
      .versions;
    expect(
      versions.map((v: { versionNo: number; current: boolean }) => [v.versionNo, v.current]),
    ).toEqual([
      [2, true],
      [1, false],
    ]);
    const restored = await send(a, 'post', `/documents/${lease.id}/versions/1/restore`).expect(201);
    expect(restored.body.versionNo).toBe(3);
    expect((await a.agent.get(`/documents/${lease.id}/content`).expect(200)).text).toContain(
      '1,200 pounds',
    );
  });

  it('ignores a proposal whose text is not in the document', async () => {
    const a = await signedInAgent(h.app);
    const lease = await readyDoc(a, LEASE, 'lease.md');
    const conv = (
      await send(a, 'post', '/conversations')
        .send({ documentIds: [lease.id] })
        .expect(201)
    ).body.conversation;
    h.ctx.ai.fake.script = {
      text: 'Done.',
      tool: {
        name: 'propose_edit',
        arguments: { document: 'D1', summary: 'x', changes: [{ before: 'not there', after: 'y' }] },
      },
    };
    const out = await ask(a, conv.id, 'Change something');
    expect(out.events.some((e) => e.event === 'notice')).toBe(true);
    expect(
      (must(out.events.find((e) => e.event === 'done')).data.message as { proposal: unknown })
        .proposal,
    ).toBeNull();
  });
});

describe('a document whose new version is still being indexed', () => {
  it('never answers from the older version, and says it is being updated', async () => {
    const a = await signedInAgent(h.app);
    const lease = await readyDoc(a, LEASE, 'lease.md');
    const conv = (
      await send(a, 'post', '/conversations')
        .send({ documentIds: [lease.id] })
        .expect(201)
    ).body.conversation;
    // A newer version became current; its passages are not stored yet.
    await collection(h.t.db, 'documents').updateOne(
      { _id: new ObjectId(lease.id) },
      { $set: { currentVersionId: new ObjectId() } },
    );
    const { status, events } = await ask(a, conv.id, 'How much is the deposit?');
    expect(status).toBe(200);
    const sent = must(h.ctx.ai.fake.lastRequest);
    expect(sent.system).toContain('a new version is being prepared');
    expect(sent.system).not.toContain('1,200 pounds');
    const done = must(events.find((e) => e.event === 'done')).data.message as {
      citations: unknown[];
    };
    expect(done.citations).toEqual([]);
  });
});

describe('asking about a selected passage', () => {
  it('sends the selection as marked data, stores it encrypted, and keeps it on regenerate', async () => {
    const a = await signedInAgent(h.app);
    const lease = await readyDoc(a, LEASE, 'lease.md');
    const recipes = await readyDoc(a, RECIPES, 'recipes.md');
    const conv = (
      await send(a, 'post', '/conversations')
        .send({ documentIds: [lease.id] })
        .expect(201)
    ).body.conversation;
    const selected = 'The deposit is 1,200 pounds, returned within 30 days';

    const { status, events } = await ask(a, conv.id, 'Is this refundable?', {
      quote: { documentId: lease.id, text: selected },
    });
    expect(status).toBe(200);
    const sent = must(h.ctx.ai.fake.lastRequest);
    const last = must(sent.messages.at(-1)).content;
    expect(last).toContain(`<selection>\n${selected}\n</selection>`);
    expect(last).toContain('D1 "lease"');
    expect(last.endsWith('Is this refundable?')).toBe(true);
    // The passage the selection came from is among the sources.
    expect(sent.system).toContain('1,200 pounds');
    const answer = must(events.find((e) => e.event === 'done')).data.message as { id: string };

    const stored = await collection(h.t.db, 'messages')
      .find({ conversationId: new ObjectId(conv.id), role: 'user' })
      .toArray();
    expect(stored[0]?.quote?.documentId.toHexString()).toBe(lease.id);
    expect(JSON.stringify(stored)).not.toContain('1,200');

    const read = (await a.agent.get(`/conversations/${conv.id}`).expect(200)).body;
    expect(read.messages[0].quote).toEqual({ documentId: lease.id, text: selected });

    h.ctx.ai.fake.lastRequest = null;
    await send(a, 'post', `/conversations/${conv.id}/messages/${answer.id}/regenerate`)
      .send({})
      .expect(200);
    const resent = h.ctx.ai.fake.lastRequest as { messages: { content: string }[] } | null;
    expect(resent?.messages.at(-1)?.content).toContain(selected);

    // Only documents in the chat can be quoted, and only within the size limit.
    const out = await ask(a, conv.id, 'And this?', {
      quote: { documentId: recipes.id, text: 'Bake the bread' },
    });
    expect(out.status).toBe(400);
    expect(JSON.parse(out.res.body as string)).toMatchObject({ error: 'quote_out_of_scope' });
    const long = await ask(a, conv.id, 'And this?', {
      quote: { documentId: lease.id, text: 'x'.repeat(4001) },
    });
    expect(long.status).toBe(400);
  });
});

describe('chat helpers', () => {
  it('drops citations of sources the model was not given and renumbers the rest', () => {
    const s = (label: string) => ({
      label,
      docLabel: 'D1',
      title: 't',
      documentId: new ObjectId(),
      versionId: new ObjectId(),
      chunkId: new ObjectId(),
      page: 1,
      sectionPath: [],
      text: '',
      score: 1,
    });
    const out = checkCitations('A [S2]. B [S9]. C [S1] and [S2].', [s('S1'), s('S2')]);
    expect(out.text).toBe('A [1]. B. C [2] and [1].');
    expect(out.citations).toHaveLength(2);
  });

  it('reads grouped and full-width source markers as separate citations', () => {
    const s = (label: string) => ({
      label,
      docLabel: 'D1',
      title: 't',
      documentId: new ObjectId(),
      versionId: new ObjectId(),
      chunkId: new ObjectId(),
      page: 1,
      sectionPath: [],
      text: '',
      score: 1,
    });
    const sources = [s('S1'), s('S2'), s('S3')];
    expect(checkCitations('A [S1, S3]. B [S2; 1]. C 【S2】.', sources).text).toBe(
      'A [1][2]. B [3][1]. C [3].',
    );
    expect(checkCitations('Only out of scope [S7, S8].', sources).text).toBe('Only out of scope.');
  });

  it('applies exact, unique changes only', () => {
    expect(applyChanges('a b c', [{ before: 'b', after: 'B' }])).toBe('a B c');
    expect(() => applyChanges('a b b', [{ before: 'b', after: 'x' }])).toThrow(EditError);
    expect(() => applyChanges('a', [{ before: 'z', after: 'x' }])).toThrow(EditError);
    expect(applyChanges('$1', [{ before: '$1', after: '$$2' }])).toBe('$$2');
  });
});

describe('editing by hand', () => {
  it('saves an edit as a new version, re-indexes it, and refuses stale or bad edits', async () => {
    const a = await signedInAgent(h.app);
    const other = await signedInAgent(h.app);
    const lease = await readyDoc(a, LEASE, 'lease.md');
    const edit = (body: string | Buffer, base: string | null, who: Agent = a) => {
      const req = send(who, 'put', `/documents/${lease.id}/content`).set(
        'Content-Type',
        'text/markdown',
      );
      return (base ? req.set('If-Match', base) : req).send(body);
    };
    const edited = LEASE.replace('1,200 pounds', '1,350 pounds');

    // Guards: no base version, unchanged, empty, not UTF-8, someone else's document.
    await edit(edited, null).expect(428);
    expect((await edit(LEASE, lease.versionId).expect(400)).body.error).toBe('no_changes');
    expect((await edit('   \n', lease.versionId).expect(400)).body.error).toBe('empty_document');
    expect(
      (await edit(Buffer.from([0xff, 0xfe, 0x41]), lease.versionId).expect(400)).body.error,
    ).toBe('invalid_text');
    await edit(edited, lease.versionId, other).expect(404);

    const saved = await edit(edited, lease.versionId).expect(201);
    expect(saved.body.versionNo).toBe(2);
    const content = await a.agent.get(`/documents/${lease.id}/content`).expect(200);
    expect(content.text).toContain('1,350 pounds');
    expect(
      h.jobs.jobs.some(
        (j) =>
          j.type === 'reindex' &&
          (j.payload as { versionId: string }).versionId === saved.body.versionId,
      ),
    ).toBe(true);
    const versions = (await a.agent.get(`/documents/${lease.id}/versions`).expect(200)).body
      .versions;
    expect(versions[0]).toMatchObject({ versionNo: 2, source: 'edit', current: true });

    // An edit started from version 1 (another tab) must not overwrite version 2.
    expect((await edit(LEASE + '\nMore.', lease.versionId).expect(409)).body.error).toBe(
      'document_changed',
    );

    // Stored encrypted, never as plain text.
    const raw = await collection(h.t.db, 'documentVersions').findOne({
      _id: new ObjectId(saved.body.versionId as string),
    });
    expect(JSON.stringify(raw)).not.toContain('1,350 pounds');
  });

  it('refuses an edit over the size limit', async () => {
    const a = await signedInAgent(h.app);
    const doc = await readyDoc(a, LEASE, 'lease.md');
    const res = await send(a, 'put', `/documents/${doc.id}/content`)
      .set('Content-Type', 'text/markdown')
      .set('If-Match', doc.versionId)
      .send('x'.repeat(MAX_EDIT_BYTES + 1))
      .expect(413);
    expect(res.body.error).toBe('edit_too_large');
  });
});

describe('when the AI provider fails', () => {
  it('says why and charges nothing', async () => {
    const a = await signedInAgent(h.app);
    const lease = await readyDoc(a, LEASE, 'lease.md');
    const conv = (
      await send(a, 'post', '/conversations')
        .send({ documentIds: [lease.id] })
        .expect(201)
    ).body.conversation;
    const credits = async () =>
      must(await collection(h.t.db, 'users').findOne({ _id: new ObjectId(a.userId) })).credits;
    const before = (await credits()).balance;
    const cases: [ProviderError, string][] = [
      [new ProviderError('openai', 404, false, 'model_not_found'), 'ai_model_not_found'],
      [new ProviderError('openai', 401, false, 'invalid_api_key'), 'ai_not_configured'],
      [new ProviderError('openai', 429, true, 'insufficient_quota'), 'ai_quota'],
      [new ProviderError('openai', 503, true), 'ai_busy'],
      [new ProviderError('openai', 400, false, 'param:reasoning_effort'), 'model_failed'],
    ];
    for (const [fail, code] of cases) {
      h.ctx.ai.fake.script = { fail };
      const { events } = await ask(a, conv.id, 'Who is the tenant?');
      expect(events.find((e) => e.event === 'error')?.data.code).toBe(code);
    }
    const after = await credits();
    expect(after.balance).toBe(before);
    expect(after.reserved).toBe(0);
  });
});

describe('chat titles', () => {
  it('names a chat from its first question with the model, once', async () => {
    const a = await signedInAgent(h.app);
    const lease = await readyDoc(a, LEASE, 'lease.md');
    const conv = (
      await send(a, 'post', '/conversations')
        .send({ documentIds: [lease.id] })
        .expect(201)
    ).body.conversation;
    await ask(a, conv.id, 'How much is the deposit for this lease?');
    const title = async () =>
      (await a.agent.get(`/conversations/${conv.id}`).expect(200)).body.conversation.title;
    // The offline model titles from the question's content words.
    expect(await title()).toBe('Deposit lease');
    await ask(a, conv.id, 'Who is the landlord?');
    expect(await title()).toBe('Deposit lease');
    // Stored encrypted, never as plain text.
    const raw = await collection(h.t.db, 'conversations').findOne({
      _id: new ObjectId(conv.id as string),
    });
    expect(JSON.stringify(raw)).not.toContain('Deposit lease');
  });

  it('cleans what the model returns', () => {
    expect(cleanTitle('"Lease Deposit Terms."')).toBe('Lease Deposit Terms');
    expect(cleanTitle('Title: Hotel cap\nextra line')).toBe('Hotel cap');
    expect(cleanTitle('  ')).toBeNull();
    const long = cleanTitle('word '.repeat(30));
    expect(long?.length).toBeLessThanOrEqual(61);
    expect(long?.endsWith('…')).toBe(true);
  });
});
