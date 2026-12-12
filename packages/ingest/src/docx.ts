import mammoth from 'mammoth';
import TurndownService from 'turndown';
import { table } from './markdown';
import { openOffice } from './zip';
import { pageMarker, type Extraction } from './types';

/** The bit of the DOM turndown hands to rules that the table rule uses. */
interface Element {
  querySelectorAll(selector: string): ArrayLike<Element>;
  textContent: string | null;
}

function turndown(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  td.remove(['img', 'script', 'style']);
  td.addRule('table', {
    filter: 'table',
    replacement: (_content, node) => {
      const rows = Array.from((node as unknown as Element).querySelectorAll('tr')).map((tr) =>
        Array.from(tr.querySelectorAll('td,th')).map((c) => c.textContent ?? ''),
      );
      return rows.length ? `\n\n${table(rows)}\n\n` : '';
    },
  });
  return td;
}

/** Word document to Markdown: headings, lists, tables and links; images are left out. */
export async function extractDocx(bytes: Uint8Array): Promise<Extraction> {
  openOffice(bytes, 'docx');
  const { value: html } = await mammoth.convertToHtml(
    { buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) },
    // Drop images instead of inlining them as data URLs.
    { convertImage: mammoth.images.imgElement(() => Promise.resolve({ src: '' })) },
  );
  const body = turndown().turndown(html).trim();
  return { markdown: `${pageMarker(1)}\n\n${body}\n`, pageCount: null, emptyPages: [] };
}
