import { describe, expect, it } from 'vitest';
import { chunkMarkdown } from './chunk';
import { fillPages } from './pages';
import { renderPdfPages } from './pdf';
import { samplePdf } from './samples';

describe('chunkMarkdown', () => {
  const doc = [
    '<!-- page: 1 -->',
    '# Lease',
    'Intro paragraph about the lease.',
    '<!-- page: 2 -->',
    '## Rent',
    ...Array.from({ length: 40 }, (_, i) => `Rent clause ${i}. ${'word '.repeat(30)}`),
    '<!-- page: 3 -->',
    '## Deposit',
    'The deposit is 1,200 and is returned within 30 days.',
  ].join('\n\n');

  it('covers every paragraph, keeps pages and headings, and overlaps', () => {
    const chunks = chunkMarkdown(doc, { maxChars: 1200, overlapChars: 100 });
    expect(chunks.length).toBeGreaterThan(3);
    const all = chunks.map((c) => c.text).join('\n');
    for (let i = 0; i < 40; i++) expect(all).toContain(`Rent clause ${i}.`);
    expect(all).toContain('returned within 30 days');
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(1200);

    const deposit = chunks.find((c) => c.text.includes('returned within 30 days'));
    expect(deposit?.pageEnd).toBe(3);
    // A chunk takes the headings of the paragraph it starts with.
    expect(deposit?.sectionPath[0]).toBe('Lease');
    expect(chunks[1]?.sectionPath).toEqual(['Lease', 'Rent']);
    expect(chunks[0]?.pageStart).toBe(1);
    expect(chunks.map((c) => c.ordinal)).toEqual(chunks.map((_, i) => i));
  });

  it('splits a single huge paragraph', () => {
    const chunks = chunkMarkdown('x '.repeat(10_000), { maxChars: 1000, overlapChars: 0 });
    expect(chunks.length).toBeGreaterThanOrEqual(15);
    expect(chunks.every((c) => c.text.length <= 1000)).toBe(true);
  });

  it('returns nothing for an empty document', () => {
    expect(chunkMarkdown('<!-- page: 1 -->\n\n')).toEqual([]);
  });
});

describe('fillPages', () => {
  it('fills only the empty pages', () => {
    const md = '<!-- page: 1 -->\n\nHello\n\n<!-- page: 2 -->\n\n<!-- page: 3 -->\n\nBye\n';
    const out = fillPages(
      md,
      new Map([
        [2, 'Scanned'],
        [3, 'ignored'],
      ]),
    );
    expect(out).toBe(
      '<!-- page: 1 -->\n\nHello\n\n<!-- page: 2 -->\n\nScanned\n\n<!-- page: 3 -->\n\nBye\n',
    );
  });
});

describe('renderPdfPages', () => {
  it('renders a page to PNG', async () => {
    const pages = await renderPdfPages(await samplePdf(), [3, 99]);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.page).toBe(3);
    // PNG signature.
    expect([...(pages[0]?.png.subarray(0, 4) ?? [])]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});
