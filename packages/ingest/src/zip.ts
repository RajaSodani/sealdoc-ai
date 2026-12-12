import { strFromU8, unzipSync, type Unzipped } from 'fflate';
import { ExtractionError } from './types';

/** Limits that stop a small zip from expanding into gigabytes (a "zip bomb"). */
export const ZIP_LIMITS = {
  maxEntries: 10_000,
  maxTotalBytes: 512 * 1024 * 1024,
  /** Uncompressed size over compressed size, per entry. */
  maxRatio: 1_000,
};

const MAIN_TYPES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
} as const;

export type OfficeFormat = keyof typeof MAIN_TYPES;

/**
 * Opens an Office file, checking it before anything is expanded: entry count, declared
 * sizes and ratios, safe paths, no macros, and the right kind of document (a .docx that is
 * really a spreadsheet, or a macro-enabled .docm renamed .docx, is refused).
 * `want` picks which entries to expand and return.
 */
export function openOffice(
  bytes: Uint8Array,
  format: OfficeFormat,
  want: (name: string) => boolean = () => false,
): Unzipped {
  let entries = 0;
  let total = 0;
  let macros = false;
  let unsafe = false;
  let files: Unzipped;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        entries += 1;
        total += file.originalSize;
        const name = file.name;
        if (name.startsWith('/') || name.split('/').includes('..')) unsafe = true;
        if (/(^|\/)(vbaProject\.bin|vbaData\.xml)$/i.test(name)) macros = true;
        if (file.size > 0 && file.originalSize / file.size > ZIP_LIMITS.maxRatio) unsafe = true;
        if (entries > ZIP_LIMITS.maxEntries || total > ZIP_LIMITS.maxTotalBytes) {
          throw new ExtractionError('too_large_to_extract');
        }
        return !unsafe && (name === '[Content_Types].xml' || want(name));
      },
    });
  } catch (err) {
    if (err instanceof ExtractionError) throw err;
    throw new ExtractionError('damaged_file');
  }
  if (unsafe) throw new ExtractionError('damaged_file');
  if (macros) throw new ExtractionError('macros_not_allowed');

  const types = files['[Content_Types].xml'];
  if (!types) throw new ExtractionError('damaged_file');
  const xml = strFromU8(types);
  if (/macroEnabled/i.test(xml)) throw new ExtractionError('macros_not_allowed');
  if (!xml.includes(MAIN_TYPES[format])) throw new ExtractionError('wrong_format');
  return files;
}
