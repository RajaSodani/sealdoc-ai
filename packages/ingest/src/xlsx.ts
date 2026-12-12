import ExcelJS from 'exceljs';
import { table } from './markdown';
import { openOffice } from './zip';
import { ExtractionError, MAX_CELLS, pageMarker, type Extraction } from './types';

/** Each sheet becomes a section with a Markdown table; formulas give their last saved value. */
export async function extractXlsx(bytes: Uint8Array): Promise<Extraction> {
  openOffice(bytes, 'xlsx');
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) as never,
    );
  } catch {
    throw new ExtractionError('damaged_file');
  }
  let cells = 0;
  const sections: string[] = [];
  let n = 0;
  workbook.eachSheet((sheet) => {
    n += 1;
    const rows: string[][] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values: string[] = [];
      for (let c = 1; c <= row.cellCount; c += 1) values.push(row.getCell(c).text ?? '');
      cells += values.length;
      if (cells > MAX_CELLS) throw new ExtractionError('too_large_to_extract');
      rows.push(values);
    });
    const name = sheet.name.replace(/[\r\n#]/g, ' ').trim();
    sections.push(
      `${pageMarker(n)}\n\n## ${name}\n\n${rows.length ? table(rows) : '_Empty sheet_'}`,
    );
  });
  return { markdown: `${sections.join('\n\n')}\n`, pageCount: null, emptyPages: [] };
}
