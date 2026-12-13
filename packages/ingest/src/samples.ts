/**
 * Sample files built at test time, so the repository holds no binary fixtures and every
 * sample's content is known exactly.
 */
import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
} from 'docx';
import ExcelJS from 'exceljs';
import { strToU8, zipSync } from 'fflate';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import PptxGenJS from 'pptxgenjs';

export async function samplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const one = doc.addPage();
  one.drawText('Quarterly Report', { x: 50, y: 720, font, size: 20 });
  one.drawText('Revenue grew 12 percent.', { x: 50, y: 690, font, size: 12 });
  const two = doc.addPage();
  two.drawText('Appendix A', { x: 50, y: 720, font, size: 16 });
  doc.addPage(); // a page with no text layer, like a scan
  return doc.save();
}

/**
 * A PDF page with a heading, a sentence drawn in two pieces, and a table whose cells are
 * drawn one by one at column positions, as reporting tools do.
 */
export async function sampleTablePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage();
  page.drawText('Q3 Budget', { x: 50, y: 760, font, size: 16 });
  page.drawText('Figures in', { x: 50, y: 730, font, size: 11 });
  page.drawText('pounds.', {
    x: 50 + font.widthOfTextAtSize('Figures in ', 11),
    y: 730,
    font,
    size: 11,
  });
  const rows = [
    ['Department', 'Budget', 'Spent'],
    ['Design', '120,000', '96,500'],
    ['Marketing', '80,000', '91,300'],
  ];
  rows.forEach((row, r) =>
    row.forEach((cell, c) =>
      page.drawText(cell, { x: 50 + c * 150, y: 690 - r * 20, font, size: 11 }),
    ),
  );
  page.drawText('Marketing is over budget.', { x: 50, y: 610, font, size: 11 });
  return doc.save();
}

export async function sampleDocx(): Promise<Uint8Array> {
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: 'Tenancy Agreement', heading: HeadingLevel.HEADING_1 }),
          new Paragraph({
            children: [
              new TextRun('The rent is '),
              new TextRun({ text: 'due monthly', bold: true }),
              new TextRun('.'),
            ],
          }),
          new Paragraph({ text: 'First item', bullet: { level: 0 } }),
          new Table({
            rows: [
              new TableRow({
                children: [
                  new TableCell({ children: [new Paragraph('Name')] }),
                  new TableCell({ children: [new Paragraph('Amount')] }),
                ],
              }),
              new TableRow({
                children: [
                  new TableCell({ children: [new Paragraph('Deposit')] }),
                  new TableCell({ children: [new Paragraph('1,200')] }),
                ],
              }),
            ],
          }),
        ],
      },
    ],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}

export async function sampleXlsx(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const sales = wb.addWorksheet('Sales');
  sales.addRow(['Region', 'Q1', 'Q2', 'Total']);
  sales.addRow(['North', 10, 20, { formula: 'B2+C2', result: 30 }]);
  sales.addRow(['South | East', 5, 7, { formula: 'B3+C3', result: 12 }]);
  wb.addWorksheet('Notes').addRow(['Checked by finance']);
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

export async function samplePptx(): Promise<Uint8Array> {
  const pres = new PptxGenJS();
  const one = pres.addSlide();
  one.addText('Launch Plan', { x: 0.5, y: 0.5, w: 8, h: 1 });
  one.addText('Ship in March & review in April', { x: 0.5, y: 2, w: 8, h: 1 });
  one.addNotes('Mention the budget');
  const two = pres.addSlide();
  two.addText('Risks', { x: 0.5, y: 0.5, w: 8, h: 1 });
  const out = (await pres.write({ outputType: 'nodebuffer' })) as Buffer;
  return new Uint8Array(out);
}

/** A minimal Office zip with the given content type and extra entries. */
export function officeZip(contentType: string, extra: Record<string, Uint8Array> = {}): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/main.xml" ContentType="${contentType}"/></Types>`,
    ),
    ...extra,
  });
}
