import { cleanText, table } from './markdown';
import { ExtractionError, MAX_CELLS, pageMarker, type Extraction } from './types';

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ExtractionError('not_utf8');
  }
}

export function extractText(bytes: Uint8Array): Extraction {
  const text = cleanText(decodeUtf8(bytes)).trimEnd();
  return { markdown: `${pageMarker(1)}\n\n${text}\n`, pageCount: null, emptyPages: [] };
}

export const extractMarkdown = extractText;

/** The delimiter used most on the first line, outside quotes: comma, semicolon or tab. */
function detectDelimiter(text: string): string {
  const firstLine = text.slice(0, text.indexOf('\n') === -1 ? undefined : text.indexOf('\n'));
  let best = ',';
  let bestCount = 0;
  for (const d of [',', ';', '\t']) {
    let count = 0;
    let quoted = false;
    for (const ch of firstLine) {
      if (ch === '"') quoted = !quoted;
      else if (ch === d && !quoted) count += 1;
    }
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

/** RFC 4180 CSV: quoted fields, doubled quotes, line breaks inside quotes. */
export function parseCsv(text: string, delimiter = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let cells = 0;
  const endField = () => {
    row.push(field);
    field = '';
    cells += 1;
    if (cells > MAX_CELLS) throw new ExtractionError('too_large_to_extract');
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === delimiter) endField();
    else if (ch === '\n') {
      endField();
      rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length > 0) {
    endField();
    rows.push(row);
  }
  return rows;
}

export function extractCsv(bytes: Uint8Array): Extraction {
  const rows = parseCsv(cleanText(decodeUtf8(bytes)));
  const body = rows.length ? table(rows) : '_Empty file_';
  return { markdown: `${pageMarker(1)}\n\n${body}\n`, pageCount: null, emptyPages: [] };
}
