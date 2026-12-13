import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { ExtractionError, ZIP_LIMITS, extract, parseCsv } from './index';
import {
  officeZip,
  sampleDocx,
  samplePdf,
  samplePptx,
  sampleTablePdf,
  sampleXlsx,
} from './samples';

const DOCX_MAIN =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const defaults = { ...ZIP_LIMITS };
afterEach(() => Object.assign(ZIP_LIMITS, defaults));

async function failsWith(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(ExtractionError);
  await expect(promise).rejects.toMatchObject({ code });
}

describe('extract', () => {
  it('PDF: text per page with markers, and pages without text flagged for OCR', async () => {
    const out = await extract('pdf', await samplePdf());
    expect(out.pageCount).toBe(3);
    expect(out.emptyPages).toEqual([3]);
    expect(out.markdown).toBe(
      '<!-- page: 1 -->\n\nQuarterly Report\nRevenue grew 12 percent.\n\n<!-- page: 2 -->\n\nAppendix A\n\n<!-- page: 3 -->\n\n\n',
    );
  });

  it('PDF: tables keep their columns, and words drawn apart keep their space', async () => {
    const out = await extract('pdf', await sampleTablePdf());
    expect(out.markdown).toContain('Figures in pounds.');
    expect(out.markdown).toContain(
      '| Department | Budget | Spent |\n| --- | --- | --- |\n| Design | 120,000 | 96,500 |\n| Marketing | 80,000 | 91,300 |',
    );
    expect(out.markdown).toMatch(/\|\n\nMarketing is over budget\./);
  });

  it('DOCX: headings, emphasis, lists and tables as Markdown', async () => {
    const out = await extract('docx', await sampleDocx());
    expect(out.pageCount).toBeNull();
    expect(out.markdown).toContain('<!-- page: 1 -->');
    expect(out.markdown).toContain('# Tenancy Agreement');
    expect(out.markdown).toContain('The rent is **due monthly**.');
    expect(out.markdown).toMatch(/-\s+First item/);
    expect(out.markdown).toContain('| Name | Amount |\n| --- | --- |\n| Deposit | 1,200 |');
  });

  it('XLSX: one section per sheet, formula results, escaped cells', async () => {
    const out = await extract('xlsx', await sampleXlsx());
    expect(out.markdown).toContain('<!-- page: 1 -->\n\n## Sales');
    expect(out.markdown).toContain('| Region | Q1 | Q2 | Total |');
    expect(out.markdown).toContain('| North | 10 | 20 | 30 |');
    expect(out.markdown).toContain('| South \\| East | 5 | 7 | 12 |');
    expect(out.markdown).toContain('<!-- page: 2 -->\n\n## Notes');
  });

  it('PPTX: slides in order with titles, text and speaker notes', async () => {
    const out = await extract('pptx', await samplePptx());
    expect(out.pageCount).toBe(2);
    expect(out.markdown).toContain(
      '<!-- page: 1 -->\n\n## Launch Plan\n\nShip in March & review in April',
    );
    expect(out.markdown).toContain('> Notes: Mention the budget');
    expect(out.markdown).toContain('<!-- page: 2 -->\n\n## Risks');
  });

  it('TXT and MD: kept as written, line endings and BOM normalised', async () => {
    const txt = await extract('txt', strToU8('﻿line one\r\nline two\r\n'));
    expect(txt.markdown).toBe('<!-- page: 1 -->\n\nline one\nline two\n');
    const md = await extract('md', strToU8('# Title\n\n- a\n- b\n'));
    expect(md.markdown).toBe('<!-- page: 1 -->\n\n# Title\n\n- a\n- b\n');
    await failsWith(extract('txt', new Uint8Array([0x63, 0xe9, 0x0a])), 'not_utf8');
  });

  it('CSV: quoted fields, embedded commas and line breaks, semicolon files', async () => {
    const out = await extract('csv', strToU8('name,note\n"Smith, J","said ""hi""\nthen left"\n'));
    expect(out.markdown).toBe(
      '<!-- page: 1 -->\n\n| name | note |\n| --- | --- |\n| Smith, J | said "hi" then left |\n',
    );
    expect(parseCsv('a;b\n1;2\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });
});

describe('unsafe or unreadable files', () => {
  it('refuses macro-enabled Office files, even renamed', async () => {
    const docm = officeZip('application/vnd.ms-word.document.macroEnabled.main+xml');
    await failsWith(extract('docx', docm), 'macros_not_allowed');
    const vba = officeZip(DOCX_MAIN, { 'word/vbaProject.bin': new Uint8Array(10) });
    await failsWith(extract('docx', vba), 'macros_not_allowed');
  });

  it('refuses an Office file of another kind', async () => {
    await failsWith(extract('xlsx', await sampleDocx()), 'wrong_format');
    await failsWith(extract('pptx', await sampleXlsx()), 'wrong_format');
  });

  it('refuses zip bombs and unsafe paths', async () => {
    ZIP_LIMITS.maxRatio = 50;
    const bomb = officeZip(DOCX_MAIN, { 'word/document.xml': new Uint8Array(1024 * 1024) });
    await failsWith(extract('docx', bomb), 'damaged_file');
    Object.assign(ZIP_LIMITS, defaults);

    ZIP_LIMITS.maxTotalBytes = 1024;
    await failsWith(extract('docx', await sampleDocx()), 'too_large_to_extract');
    Object.assign(ZIP_LIMITS, defaults);

    ZIP_LIMITS.maxEntries = 3;
    await failsWith(extract('docx', await sampleDocx()), 'too_large_to_extract');
    Object.assign(ZIP_LIMITS, defaults);

    const escape = zipSync({
      '[Content_Types].xml': strToU8(DOCX_MAIN),
      '../evil.xml': strToU8('x'),
    });
    await failsWith(extract('docx', escape), 'damaged_file');
  });

  it('reports damaged files instead of crashing', async () => {
    await failsWith(extract('pdf', strToU8('%PDF-1.7 nothing else')), 'damaged_file');
    await failsWith(extract('docx', strToU8('PK\x03\x04 not really a zip')), 'damaged_file');
  });
});
