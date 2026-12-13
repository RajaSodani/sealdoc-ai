import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ExtractionError, MAX_PDF_PAGES, pageMarker, type Extraction } from './types';

interface TextItem {
  str: string;
  hasEOL: boolean;
  transform: number[];
  width?: number;
  height?: number;
}

/** A line of a page, split into cells where the text has wide horizontal gaps. */
type Line = string[];

/**
 * Rebuilds a page's lines from pdf.js text pieces, using their positions: a jump in the
 * baseline starts a new line, a wide gap on the same line starts a new cell (table
 * columns), and a small gap is a space, so words drawn separately do not run together.
 */
function pageLines(items: unknown[]): Line[] {
  const lines: Line[] = [];
  let cells: string[] = [''];
  let lastY: number | null = null;
  let lastEnd: number | null = null;
  const endLine = () => {
    const trimmed = cells.map((c) => c.replace(/\s+/g, ' ').trim());
    if (trimmed.some(Boolean)) lines.push(trimmed.filter((c, i) => c || i === 0));
    cells = [''];
    lastEnd = null;
  };
  for (const raw of items) {
    if (!raw || typeof raw !== 'object' || !('str' in raw)) continue;
    const item = raw as TextItem;
    const [a = 0, b = 0, c = 0, d = 0, x = 0, y = 0] = item.transform;
    const size = Math.hypot(c, d) || Math.hypot(a, b) || item.height || 10;
    if (lastY !== null && Math.abs(y - lastY) > Math.max(2, size * 0.3)) endLine();
    const wide = Math.max(size * 1.2, 8);
    if (item.str !== '' && item.str.trim() === '') {
      // pdf.js turns a horizontal jump into a whitespace piece as wide as the jump.
      const width = Math.abs(item.width ?? 0);
      if (width > wide) cells.push('');
      else cells[cells.length - 1] += ' ';
      lastEnd = (lastEnd ?? x) + width;
    } else if (item.str !== '') {
      const cell = cells.length - 1;
      if (lastEnd !== null) {
        const gap = x - lastEnd;
        if (gap > wide) cells.push('');
        else if (gap > size * 0.15 && !/\s$/.test(cells[cell] ?? '') && !/^\s/.test(item.str))
          cells[cell] += ' ';
      }
      cells[cells.length - 1] += item.str;
      lastEnd = x + (item.width ?? 0);
    }
    lastY = y;
    if (item.hasEOL) endLine();
  }
  endLine();
  return lines;
}

const cellText = (cell: string) => cell.replace(/\|/g, '\\|');

/**
 * Lines as Markdown. Two or more consecutive lines with the same number of cells (two or
 * more) are a table; other multi-cell lines keep a wide space between their cells.
 */
function linesToMarkdown(lines: Line[]): string {
  const out: string[] = [];
  for (let i = 0; i < lines.length;) {
    const cols = lines[i]?.length ?? 0;
    let end = i + 1;
    while (cols >= 2 && end < lines.length && lines[end]?.length === cols) end += 1;
    if (cols >= 2 && end - i >= 2) {
      const rows = lines.slice(i, end).map((r) => `| ${r.map(cellText).join(' | ')} |`);
      out.push('', rows[0] ?? '', `|${' --- |'.repeat(cols)}`, ...rows.slice(1), '');
      i = end;
    } else {
      out.push((lines[i] ?? []).join('   '));
      i += 1;
    }
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** A page's text as Markdown, tables included. */
function pageText(items: unknown[]): string {
  return linesToMarkdown(pageLines(items));
}

/** Text of every page. Fonts are not loaded and XFA forms are not rendered; pdf.js never runs PDF JavaScript. */
export async function extractPdf(bytes: Uint8Array): Promise<Extraction> {
  const task = getDocument({
    data: bytes,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  let pdf;
  try {
    pdf = await task.promise;
  } catch (err) {
    await task.destroy();
    const name = (err as { name?: string }).name;
    throw new ExtractionError(name === 'PasswordException' ? 'password_protected' : 'damaged_file');
  }
  try {
    if (pdf.numPages > MAX_PDF_PAGES) throw new ExtractionError('too_large_to_extract');
    const parts: string[] = [];
    const emptyPages: number[] = [];
    for (let n = 1; n <= pdf.numPages; n += 1) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const text = pageText(content.items);
      page.cleanup();
      if (!text) emptyPages.push(n);
      parts.push(`${pageMarker(n)}\n\n${text}`);
    }
    return { markdown: `${parts.join('\n\n')}\n`, pageCount: pdf.numPages, emptyPages };
  } finally {
    await task.destroy();
  }
}

/** Most pages rendered for OCR in one call: rendering is memory-hungry. */
export const MAX_RENDER_BATCH = 8;

/**
 * Renders the given pages as PNG images, for reading scanned pages with a vision model.
 * Scale 2 gives about 150 dpi on a letter page: enough for OCR, small enough to send.
 */
export async function renderPdfPages(
  bytes: Uint8Array,
  pages: number[],
  scale = 2,
): Promise<{ page: number; png: Uint8Array }[]> {
  if (pages.length > MAX_RENDER_BATCH) throw new RangeError('too many pages in one batch');
  const task = getDocument({
    data: bytes,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  let pdf;
  try {
    pdf = await task.promise;
  } catch (err) {
    await task.destroy();
    const name = (err as { name?: string }).name;
    throw new ExtractionError(name === 'PasswordException' ? 'password_protected' : 'damaged_file');
  }
  try {
    const out: { page: number; png: Uint8Array }[] = [];
    for (const n of pages) {
      if (n < 1 || n > pdf.numPages) continue;
      const page = await pdf.getPage(n);
      // Cap the size: a huge page size would otherwise allocate a huge canvas.
      const base = page.getViewport({ scale: 1 });
      const fit = Math.min(scale, 3000 / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale: fit });
      const factory = (pdf as unknown as { canvasFactory: CanvasFactory }).canvasFactory;
      const { canvas, context } = factory.create(
        Math.ceil(viewport.width),
        Math.ceil(viewport.height),
      );
      await page.render({ canvas, canvasContext: context, viewport } as never).promise;
      out.push({ page: n, png: new Uint8Array(canvas.toBuffer('image/png')) });
      factory.destroy({ canvas, context });
      page.cleanup();
    }
    return out;
  } finally {
    await task.destroy();
  }
}

interface CanvasFactory {
  create(
    width: number,
    height: number,
  ): { canvas: { toBuffer(type: 'image/png'): Buffer }; context: unknown };
  destroy(entry: { canvas: unknown; context: unknown }): void;
}
