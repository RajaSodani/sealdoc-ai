import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ExtractionError, MAX_PDF_PAGES, pageMarker, type Extraction } from './types';

interface TextItem {
  str: string;
  hasEOL: boolean;
  transform: number[];
}

function pageText(items: unknown[]): string {
  let out = '';
  let lastY: number | null = null;
  for (const raw of items) {
    if (!raw || typeof raw !== 'object' || !('str' in raw)) continue;
    const item = raw as TextItem;
    const y = item.transform[5] ?? 0;
    // A jump in the baseline is a new line even when the PDF does not say so.
    if (lastY !== null && Math.abs(y - lastY) > 2 && !out.endsWith('\n')) out += '\n';
    out += item.str;
    // pdf.js marks line ends with empty items too; one line break is enough.
    if (item.hasEOL && !(item.str === '' && out.endsWith('\n'))) out += '\n';
    lastY = y;
  }
  return out.replace(/[ \t]+\n/g, '\n').trim();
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
