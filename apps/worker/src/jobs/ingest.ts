import { decryptText, deriveKey, encryptText, openDocumentKey, wipe } from '@sealdoc/crypto';
import { ObjectId, type DocumentDoc, type UserScope, type WithId } from '@sealdoc/db';
import { ExtractionError, MAX_RENDER_BATCH, fillPages, type Extraction } from '@sealdoc/ingest';
import {
  createEncryptedFile,
  deleteEncryptedFile,
  deleteVersion,
  getFile,
  markComplete,
  readAllDecrypted,
  saveVersion,
  writeSegments,
} from '@sealdoc/storage';
import { MongoServerError } from 'mongodb';
import { userKeyFor, type WorkerContext } from '../context';
import { extractInSandbox, renderInSandbox } from '../extract/sandbox';
import { PermanentJobError } from './errors';
import { indexVersion } from './indexing';
import type { IngestJob, IngestResult } from './runner';
import { ENCRYPTION_SEGMENT_BYTES, UPLOAD_PART_BYTES } from '@sealdoc/shared';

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
    let target: Replacement | null = null;
    try {
      // A newer file for an existing document: its bytes are needed again, under the
      // other document's key, so open that document before the plaintext is wiped.
      if (doc.replaces) target = await openReplacementTarget(ctx, scope, doc, userKey, bytes);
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
    } catch (err) {
      if (target) await target.discard();
      throw err;
    } finally {
      bytes.fill(0);
    }
    if (
      markdown
        .trim()
        .replace(/<!-- page: \d+ -->/g, '')
        .trim() === ''
    ) {
      if (target) await target.discard();
      throw new PermanentJobError('no_text_found');
    }
    if (target) {
      try {
        return await target.merge(markdown, extraction.pageCount, report);
      } catch (err) {
        await target.discard();
        throw err;
      } finally {
        target.close();
      }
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

interface Replacement {
  /** Makes the extracted text the document's next version and indexes it. */
  merge(
    markdown: string,
    pageCount: number | null,
    report: IngestJob['report'],
  ): Promise<IngestResult>;
  /** Removes the re-encrypted copy when reading the newer file failed. */
  discard(): Promise<void>;
  close(): void;
}

/**
 * Prepares to fold a newer upload into the document it replaces. The file is encrypted
 * again with that document's own key (every file is bound to its document), so it can
 * become the document's original. Nothing visible changes until merge().
 */
async function openReplacementTarget(
  ctx: WorkerContext,
  scope: UserScope,
  upload: WithId<DocumentDoc>,
  userKey: Buffer,
  bytes: Buffer,
): Promise<Replacement> {
  const db = ctx.mongo.db;
  if (!upload.replaces) throw new PermanentJobError('replaced_document_missing');
  const target = await scope.documents.findOne({ _id: upload.replaces, deletedAt: null });
  if (!target?.currentVersionId) throw new PermanentJobError('replaced_document_missing');
  const dek = openDocumentKey(userKey, target._id.toHexString(), target.encryption.wrappedDek);

  // A retry after the merge already happened only needs to finish indexing.
  const merged =
    upload.mergedVersionId && target.currentVersionId.equals(upload.mergedVersionId)
      ? upload.mergedVersionId
      : null;
  let fileId: ObjectId | null = null;
  /** Once the document points at the new file, it must never be discarded. */
  let swapped = Boolean(merged);
  if (!merged) {
    fileId = await createEncryptedFile(db, {
      userId: upload.userId,
      objectId: target._id.toHexString(),
      plaintextSize: bytes.length,
    });
    const file = await getFile(db, fileId);
    if (!file) throw new Error('new file record missing');
    const step = UPLOAD_PART_BYTES;
    for (let at = 0; at < bytes.length; at += step) {
      await writeSegments(
        db,
        file,
        dek,
        at / ENCRYPTION_SEGMENT_BYTES,
        bytes.subarray(at, at + step),
      );
    }
    await markComplete(db, fileId);
  }

  return {
    async merge(markdown, pageCount, report) {
      let versionId = merged;
      if (!versionId) {
        versionId = await nextVersion(db, scope, dek, target._id, markdown);
        const fields = deriveKey(userKey, 'fields');
        try {
          const fileName = decryptText(fields, upload.fileNameEnc, {
            collection: 'documents',
            id: upload._id.toHexString(),
            field: 'fileNameEnc',
          });
          await scope.documents.updateOne(
            { _id: upload._id },
            { $set: { mergedVersionId: versionId } },
          );
          // The document now answers from the new version only; its old original goes.
          await scope.documents.updateOne(
            { _id: target._id, deletedAt: null },
            {
              $set: {
                currentVersionId: versionId,
                'storage.fileId': fileId,
                format: upload.format,
                mimeType: upload.mimeType,
                sizeBytes: upload.sizeBytes,
                contentHmac: upload.contentHmac,
                pageCount,
                fileNameEnc: encryptText(fields, fileName, {
                  collection: 'documents',
                  id: target._id.toHexString(),
                  field: 'fileNameEnc',
                }),
                'processing.stage': 'embed',
                'processing.progress': 0,
                updatedAt: new Date(),
              },
            },
          );
          swapped = true;
        } finally {
          fields.fill(0);
        }
        if (target.storage.fileId) await deleteEncryptedFile(db, target.storage.fileId);
      }
      await indexVersion(
        ctx,
        scope,
        { userKey, dek },
        { documentId: target._id, versionId, markdown },
        report,
      );
      await scope.documents.updateOne(
        { _id: target._id, currentVersionId: versionId },
        { $set: { 'processing.stage': null, 'processing.progress': 100, updatedAt: new Date() } },
      );
      // The upload's own copy of the file is no longer needed.
      if (upload.storage.fileId) await deleteEncryptedFile(db, upload.storage.fileId);
      return { pageCount, mergedInto: target._id };
    },
    async discard() {
      if (fileId && !swapped) await deleteEncryptedFile(db, fileId);
    },
    close() {
      wipe(dek);
    },
  };
}

/** Saves the text as the document's next version number, retrying if another took it. */
async function nextVersion(
  db: WorkerContext['mongo']['db'],
  scope: UserScope,
  dek: Buffer,
  documentId: ObjectId,
  content: string,
): Promise<ObjectId> {
  for (let attempt = 0; ; attempt++) {
    const last = await scope.documentVersions.findOne(
      { documentId },
      { sort: { versionNo: -1 }, projection: { versionNo: 1 } },
    );
    const _id = new ObjectId();
    try {
      await saveVersion(db, scope, dek, {
        _id,
        documentId,
        versionNo: (last?.versionNo ?? 0) + 1,
        source: 'upload',
        content,
      });
      return _id;
    } catch (err) {
      if (!(err instanceof MongoServerError && err.code === 11000) || attempt >= 3) throw err;
    }
  }
}
