import { collection, forUser, ObjectId } from '@sealdoc/db';
import { must } from '@sealdoc/db/testing';
import { purgeDue, saveVersion } from '@sealdoc/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { send, signedInAgent, startHarness, uploadText, type Harness } from '../test/harness';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

describe('folders and labels', () => {
  it('creates, nests, renames, moves and refuses loops', async () => {
    const a = await signedInAgent(h.app);
    const top = (await send(a, 'post', '/library/folders').send({ name: 'Contracts' }).expect(201))
      .body.folder;
    const sub = (
      await send(a, 'post', '/library/folders').send({ name: '2026', parentId: top.id }).expect(201)
    ).body.folder;
    await send(a, 'post', '/library/folders').send({ name: 'Contracts' }).expect(409);
    await send(a, 'patch', `/library/folders/${top.id}`).send({ parentId: sub.id }).expect(400);
    await send(a, 'patch', `/library/folders/${sub.id}`).send({ name: 'Old' }).expect(200);

    const list = (await a.agent.get('/library/folders').expect(200)).body.folders;
    expect(list.map((f: { name: string }) => f.name).sort()).toEqual(['Contracts', 'Old']);
    // Names are stored encrypted.
    const raw = await collection(h.t.db, 'folders')
      .find({ userId: new ObjectId(a.userId) })
      .toArray();
    expect(JSON.stringify(raw)).not.toContain('Contracts');

    // A folder with something in it cannot be deleted.
    await send(a, 'delete', `/library/folders/${top.id}`).expect(409);
    await send(a, 'delete', `/library/folders/${sub.id}`).expect(200);
    await send(a, 'delete', `/library/folders/${top.id}`).expect(200);
  });

  it("renames, moves and labels a document, and can't see another user's folder", async () => {
    const a = await signedInAgent(h.app);
    const other = await signedInAgent(h.app);
    const id = await uploadText(a, 'lease text\n', 'lease.txt');
    const folder = (await send(a, 'post', '/library/folders').send({ name: 'Home' }).expect(201))
      .body.folder;
    const theirs = (await send(other, 'post', '/library/folders').send({ name: 'X' }).expect(201))
      .body.folder;
    const label = (
      await send(a, 'post', '/library/labels')
        .send({ name: 'Urgent', color: '#ff0000' })
        .expect(201)
    ).body.label;

    const res = await send(a, 'patch', `/documents/${id}`)
      .send({ title: 'My lease', folderId: folder.id, labelIds: [label.id] })
      .expect(200);
    expect(res.body.document).toMatchObject({
      title: 'My lease',
      folderId: folder.id,
      labelIds: [label.id],
    });
    await send(a, 'patch', `/documents/${id}`).send({ folderId: theirs.id }).expect(404);
    await send(other, 'patch', `/documents/${id}`).send({ title: 'x' }).expect(404);

    const labels = (await a.agent.get('/library/labels').expect(200)).body.labels;
    expect(labels).toEqual([{ id: label.id, name: 'Urgent', color: '#ff0000' }]);
    await send(a, 'post', '/library/labels').send({ name: 'urgent' }).expect(409);
    await send(a, 'delete', `/library/labels/${label.id}`).expect(200);
    expect((await a.agent.get(`/documents/${id}`).expect(200)).body.document.labelIds).toEqual([]);
  });
});

describe('delete and purge', () => {
  it('hides a deleted document at once and purges every trace, keys included', async () => {
    const a = await signedInAgent(h.app);
    const id = await uploadText(a, 'secret clause\n');
    const documentId = new ObjectId(id);
    const userId = new ObjectId(a.userId);
    const docs = collection(h.t.db, 'documents');
    const doc = must(await docs.findOne({ _id: documentId }));
    // Give it a version, as the worker would.
    const scope = forUser(h.t.db, userId);
    await saveVersion(h.t.db, scope, Buffer.alloc(32, 1), {
      _id: new ObjectId(),
      documentId,
      versionNo: 1,
      source: 'extraction',
      content: 'secret clause',
    });

    // A question that quoted the document.
    const quoting = new ObjectId();
    const sealed = { v: 1, iv: 'aXY=', ct: 'Y3Q=', tag: 'dGFn' } as never;
    await collection(h.t.db, 'messages').insertOne({
      _id: quoting,
      conversationId: new ObjectId(),
      userId,
      role: 'user',
      contentEnc: sealed,
      mentionedDocumentIds: [],
      quote: { documentId, textEnc: sealed },
      citations: [],
      proposal: null,
      provider: null,
      model: null,
      regeneratedFromId: null,
      variant: 1,
      usage: null,
      creditsCharged: 0,
      status: 'complete',
      createdAt: new Date(),
    });

    const del = await send(a, 'delete', `/documents/${id}`).expect(200);
    expect(new Date(del.body.purgeAfter).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    await a.agent.get(`/documents/${id}`).expect(404);
    const list = (await a.agent.get('/documents').expect(200)).body.documents;
    expect(list.map((d: { id: string }) => d.id)).not.toContain(id);
    await send(a, 'delete', `/documents/${id}`).expect(404);

    // Not due yet: nothing purged.
    await purgeDue(h.t.db);
    expect(await docs.countDocuments({ _id: documentId })).toBe(1);

    await docs.updateOne(
      { _id: documentId },
      { $set: { purgeAfter: new Date(Date.now() - 1000) } },
    );
    expect(await purgeDue(h.t.db)).toBeGreaterThanOrEqual(1);
    expect(await docs.countDocuments({ _id: documentId })).toBe(0);
    expect(await collection(h.t.db, 'documentVersions').countDocuments({ documentId })).toBe(0);
    expect(await collection(h.t.db, 'documentChunks').countDocuments({ documentId })).toBe(0);
    expect(must(await collection(h.t.db, 'messages').findOne({ _id: quoting })).quote).toBeNull();
    const files = h.t.db.collection<{ _id: ObjectId | null }>('documentFiles.files');
    expect(await files.countDocuments({ _id: doc.storage.fileId })).toBe(0);
    expect(
      await h.t.db
        .collection('documentFiles.chunks')
        .countDocuments({ files_id: doc.storage.fileId }),
    ).toBe(0);
  });
});
