import { SUPPORTED_FORMATS, type SupportedFormat } from '@sealdoc/shared';

export const MIME_TYPES: Record<SupportedFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
};

const TEXT_FORMATS = new Set<SupportedFormat>(['txt', 'md', 'csv']);

export function isTextFormat(format: SupportedFormat): boolean {
  return TEXT_FORMATS.has(format);
}

/** The format named by the file's extension, or null when it is not supported. */
export function formatFromFileName(fileName: string): SupportedFormat | null {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = fileName.slice(dot + 1).toLowerCase();
  if (ext === 'markdown') return 'md';
  return (SUPPORTED_FORMATS as readonly string[]).includes(ext) ? (ext as SupportedFormat) : null;
}

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const PDF_MAGIC = Buffer.from('%PDF-', 'latin1');

/**
 * Checks the first bytes of the file against its claimed format, so a renamed executable
 * or archive is refused before it is stored. Office files get a deeper check (content
 * types, macros) when they are extracted.
 */
export function bytesMatchFormat(format: SupportedFormat, head: Buffer): boolean {
  switch (format) {
    case 'pdf':
      // The spec allows some bytes before the header; real files put it within the first 1 KB.
      return head.subarray(0, 1024).includes(PDF_MAGIC);
    case 'docx':
    case 'xlsx':
    case 'pptx':
      return head.subarray(0, 4).equals(ZIP_MAGIC);
    default:
      return !head.includes(0);
  }
}

/**
 * Checks a whole text file as it streams past: valid UTF-8 and no NUL bytes. Feed every
 * piece in order to `push`, then call `end`.
 */
export class TextChecker {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });
  private ok = true;

  push(piece: Buffer): void {
    if (!this.ok) return;
    if (piece.includes(0)) {
      this.ok = false;
      return;
    }
    try {
      this.decoder.decode(piece, { stream: true });
    } catch {
      this.ok = false;
    }
  }

  end(): boolean {
    if (!this.ok) return false;
    try {
      this.decoder.decode();
      return true;
    } catch {
      return false;
    }
  }
}
