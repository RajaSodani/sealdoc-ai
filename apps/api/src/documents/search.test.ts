import { collection, ObjectId } from '@sealdoc/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  makeReady,
  send,
  signedInAgent,
  startHarness,
  uploadText,
  type Harness,
} from '../test/harness';
import { snippetOf } from './search';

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
  '<!-- page: 2 -->',
  '## Deposit',
  'The deposit is 1,200 pounds, returned within 30 days of the end of the tenancy.',
].join('\n\n');

async function ready(a: Awaited<ReturnType<typeof signedInAgent>>, text: string, name: string) {
  const id = await uploadText(a, text, name);
  await makeReady(h, a.userId, id, text);
  return id;
}

describe('document search', () => {
  it('finds text and titles in your own documents only', async () => {
    const a = await signedInAgent(h.app);
    const lease = await ready(a, LEASE, 'lease.md');
    const recipes = await ready(a, '# Bread\n\nBake for 40 minutes.', 'recipes.md');

    const found = (
      await send(a, 'post', '/documents/search').send({ query: 'deposit returned' }).expect(200)
    ).body.results;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ titleMatch: false, hits: 2, page: 2 });
    expect(found[0].document.id).toBe(lease);
    expect(found[0].snippet).toContain('deposit is 1,200 pounds');
    expect(found[0].passage).not.toContain('<!-- page');

    const byTitle = (
      await send(a, 'post', '/documents/search').send({ query: 'recip' }).expect(200)
    ).body.results;
    expect(byTitle.map((r: { document: { id: string } }) => r.document.id)).toEqual([recipes]);
    expect(byTitle[0].titleMatch).toBe(true);

    // Someone else finds nothing of it.
    const b = await signedInAgent(h.app);
    expect(
      (await send(b, 'post', '/documents/search').send({ query: 'deposit' }).expect(200)).body
        .results,
    ).toEqual([]);

    // Only the current version is searched.
    await collection(h.t.db, 'documents').updateOne(
      { _id: new ObjectId(lease) },
      { $set: { currentVersionId: new ObjectId() } },
    );
    expect(
      (await send(a, 'post', '/documents/search').send({ query: 'deposit' }).expect(200)).body
        .results,
    ).toEqual([]);

    await send(a, 'post', '/documents/search').send({ query: 'x' }).expect(400);
  });

  it('cuts a snippet around the first match', () => {
    const text = `${'word '.repeat(60)}the notice period is 60 days ${'tail '.repeat(60)}`;
    const s = snippetOf(text, 'notice period');
    expect(s.startsWith('…')).toBe(true);
    expect(s.endsWith('…')).toBe(true);
    expect(s).toContain('the notice period is 60 days');
    expect(s.length).toBeLessThan(240);
  });
});
