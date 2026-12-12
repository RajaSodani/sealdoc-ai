import { extractDocx } from './docx';
import { extractPdf } from './pdf';
import { extractPptx } from './pptx';
import { extractCsv, extractMarkdown, extractText } from './text';
import type { ExtractFormat, Extraction } from './types';
import { extractXlsx } from './xlsx';

export * from './types';
export * from './chunk';
export { fillPages } from './pages';
export { MAX_RENDER_BATCH, renderPdfPages } from './pdf';
export { parseCsv } from './text';
export { ZIP_LIMITS } from './zip';

const EXTRACTORS: Record<ExtractFormat, (bytes: Uint8Array) => Extraction | Promise<Extraction>> = {
  pdf: extractPdf,
  docx: extractDocx,
  xlsx: extractXlsx,
  pptx: extractPptx,
  txt: extractText,
  md: extractMarkdown,
  csv: extractCsv,
};

/** Reads a file into Markdown with page markers. Throws ExtractionError for unreadable files. */
export function extract(format: ExtractFormat, bytes: Uint8Array): Promise<Extraction> {
  // Through a promise, so a synchronous throw also arrives as a rejection.
  return Promise.resolve().then(() => EXTRACTORS[format](bytes));
}
