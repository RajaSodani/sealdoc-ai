export type ExtractFormat = 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'txt' | 'md' | 'csv';

export interface Extraction {
  /** The document as Markdown. Each page (or slide, or sheet) starts with `<!-- page: N -->`. */
  markdown: string;
  /** Pages for PDF, slides for PPTX; null where the format has no fixed pages. */
  pageCount: number | null;
  /** PDF pages with no text layer: scanned images, for OCR later. */
  emptyPages: number[];
}

/**
 * A file that cannot be read however often it is tried. `code` is safe to show the user:
 * it names the problem and never quotes the file.
 */
export class ExtractionError extends Error {
  constructor(readonly code: ExtractionErrorCode) {
    super(code);
    this.name = 'ExtractionError';
  }
}

export type ExtractionErrorCode =
  | 'damaged_file'
  | 'password_protected'
  | 'macros_not_allowed'
  | 'wrong_format'
  | 'too_large_to_extract'
  | 'not_utf8';

/** Most table cells read from one spreadsheet or CSV. */
export const MAX_CELLS = 2_000_000;
/** Most pages read from one PDF. */
export const MAX_PDF_PAGES = 5_000;

export function pageMarker(n: number): string {
  return `<!-- page: ${n} -->`;
}
