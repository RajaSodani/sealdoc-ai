import { openDocumentKey, wipe } from '@sealdoc/crypto';
import { ObjectId } from '@sealdoc/db';
import { ExtractionError, MAX_RENDER_BATCH, fillPages, type Extraction } from '@sealdoc/ingest';
import { deleteVersion, getFile, readAllDecrypted, saveVersion } from '@sealdoc/storage';
import { userKeyFor, type WorkerContext } from '../context';
import { extractInSandbox, renderInSandbox } from '../extract/sandbox';
import { PermanentJobError } from './errors';
import { indexVersion } from './indexing';
import type { IngestJob, IngestResult } from './runner';

export type IngestHandler = (ctx: WorkerContext, job: IngestJob) => Promise<IngestResult>;

/**
 * Decrypts the uploaded file, extracts its text in the sandbox, reads scanned pages with
 * the vision model, stores the text as version 1 (encrypted with the document key), then
 * chunks and embeds it. Safe to run again: earlier output from a failed attempt is replaced.
 */
export const ingestDocument: IngestHandler = async (ctx, { doc, scope, report }) => {
  const db = ctx.mongo.db;
  await report('extract', 5);
  const userKey = await userKeyFor(ctx, doc.userId);
  const dek = openDocumentKey(userKey, doc._id.toHexString(), doc.encryption.wrappedDek);
  try {
    const file = doc.storage.fileId ? await getFile(db, doc.storage.fileId) : null;
    if (!file) throw new PermanentJobError('file_missing');
    const bytes = await readAllDecrypted(db, file, dek);
    let extraction: Extraction;
    let markdown: string;
    try {
      await report('extract', 15);
      try {
        extraction = await extractInSandbox(doc.format, bytes);
      } catch (err) {
        if (err instanceof ExtractionError) throw new PermanentJobError(err.code);
        throw err;
      }
      await report('extract', 100);
      const ocr = await ocrEmptyPages(ctx, doc.format, bytes, extraction, report);
      markdown = ocr.markdown;
      await scope.documents.updateOne(
        { _id: doc._id },
        { $set: { 'processing.ocrPages': ocr.pages } },
      );
    } finally {
      bytes.fill(0);
    }
    if (
      markdown
        .trim()
        .replace(/<!-- page: \d+ -->/g, '')
        .trim() === ''
    ) {
      throw new PermanentJobError('no_text_found');
    }

    const earlier = await scope.documentVersions.findOne(
      { documentId: doc._id, versionNo: 1 },
      { projection: { _id: 1, contentFileId: 1 } },
    );
    if (earlier) await deleteVersion(db, scope, earlier);
    const versionId = new ObjectId();
    await saveVersion(db, scope, dek, {
      _id: versionId,
      documentId: doc._id,
      versionNo: 1,
      source: 'extraction',
      content: markdown,
    });
    await indexVersion(
      ctx,
      scope,
      { userKey, dek },
      { documentId: doc._id, versionId, markdown },
      report,
    );
    return { pageCount: extraction.pageCount, currentVersionId: versionId };
  } finally {
    wipe(dek);
  }
};

/**
 * Pages of a PDF with no text layer are scans: render each one and have the vision model
 * read it. Pages past OCR_MAX_PAGES stay empty, and the count is saved for the web app.
 */
async function ocrEmptyPages(
  ctx: WorkerContext,
  format: string,
  bytes: Uint8Array,
  extraction: Extraction,
  report: IngestJob['report'],
): Promise<{ markdown: string; pages: number }> {
  const pages = format === 'pdf' ? extraction.emptyPages.slice(0, ctx.env.OCR_MAX_PAGES) : [];
  if (pages.length === 0) return { markdown: extraction.markdown, pages: 0 };

  await report('ocr', 0);
  const texts = new Map<number, string>();
  for (let i = 0; i < pages.length; i += MAX_RENDER_BATCH) {
    let images;
    try {
      images = await renderInSandbox(bytes, pages.slice(i, i + MAX_RENDER_BATCH));
    } catch (err) {
      if (err instanceof ExtractionError) throw new PermanentJobError(err.code);
      throw err;
    }
    for (const { page, png } of images) {
      const result = await ctx.ai.ocr.ocr(Buffer.from(png.buffer, png.byteOffset, png.byteLength));
      png.fill(0);
      if (result.text.trim()) texts.set(page, result.text);
    }
    await report('ocr', ((i + images.length) / pages.length) * 100);
  }
  return { markdown: fillPages(extraction.markdown, texts), pages: pages.length };
}
