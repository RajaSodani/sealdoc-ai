import { createHash, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { contentHmac, decryptText, segmentCount, wipe } from '@sealdoc/crypto';
import { collection, ObjectId, type DocumentDoc, type UserScope, type WithId } from '@sealdoc/db';
import { ENCRYPTION_SEGMENT_BYTES, MAX_UPLOAD_BYTES, UPLOAD_PART_BYTES } from '@sealdoc/shared';
import {
  MIME_TYPES,
  TextChecker,
  UPLOAD_TTL_MS,
  bytesMatchFormat,
  createEncryptedFile,
  deleteEncryptedFile,
  formatFromFileName,
  getFile,
  isTextFormat,
  markComplete,
  readDecrypted,
  readVersion,
  storedSegments,
  writeSegments,
  type FileRecord,
} from '@sealdoc/storage';
import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { audit } from '../audit';
import { authOf, requireAuth } from '../auth/middleware';
import type { AppContext } from '../context';
import { HttpError, parse } from '../http/errors';
import { documentKey, documentView, encryptDocField, keysFor, newDocumentKey } from './keys';
import { searchDocuments } from './search';

/** Unfinished uploads one user may have open at once. */
export const MAX_OPEN_UPLOADS = 3;
const SEGMENTS_PER_PART = UPLOAD_PART_BYTES / ENCRYPTION_SEGMENT_BYTES;
const SHA256_HEX = /^[0-9a-f]{64}$/;

export function partCount(sizeBytes: number): number {
  return Math.ceil(sizeBytes / UPLOAD_PART_BYTES);
}

function partLength(sizeBytes: number, n: number): number {
  return Math.min(UPLOAD_PART_BYTES, sizeBytes - n * UPLOAD_PART_BYTES);
}

function objectId(value: unknown): ObjectId {
  if (typeof value !== 'string' || !/^[0-9a-f]{24}$/.test(value))
    throw new HttpError(404, 'not_found');
  return new ObjectId(value);
}

/** Strips any folder path the browser sent and refuses control characters. */
function cleanFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop()?.trim() ?? '';
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (!base || /[\u0000-\u001f\u007f]/.test(base)) throw new HttpError(400, 'invalid_file_name');
  return base;
}

function titleFrom(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return (dot > 0 ? fileName.slice(0, dot) : fileName).slice(0, 200);
}

function sameHex(a: string, b: string): boolean {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

const createUpload = z.object({
  fileName: z.string().min(1).max(255),
  sizeBytes: z.number().int().min(1),
  folderId: z.string().nullable().optional(),
  /** A newer file for this existing document: it becomes the document's next version. */
  replacesId: z.string().optional(),
});

const completeUpload = z.object({
  sha256: z.string().toLowerCase().regex(SHA256_HEX),
});

async function openUpload(scope: UserScope, id: ObjectId): Promise<WithId<DocumentDoc>> {
  const doc = await scope.documents.findOne({ _id: id, deletedAt: null });
  if (!doc) throw new HttpError(404, 'not_found');
  if (doc.status !== 'uploading') throw new HttpError(409, 'upload_finished');
  if (doc.createdAt.getTime() + UPLOAD_TTL_MS < Date.now()) {
    throw new HttpError(410, 'upload_expired');
  }
  return doc;
}

async function fileOf(ctx: AppContext, doc: DocumentDoc): Promise<FileRecord> {
  const file = doc.storage.fileId ? await getFile(ctx.mongo.db, doc.storage.fileId) : null;
  if (!file) throw new HttpError(404, 'not_found');
  return file;
}

async function removeUpload(ctx: AppContext, scope: UserScope, doc: DocumentDoc) {
  await scope.documents.deleteOne({ _id: doc._id, status: 'uploading' });
  if (doc.storage.fileId) await deleteEncryptedFile(ctx.mongo.db, doc.storage.fileId);
}

/** Parts of the upload whose every segment is stored. */
function receivedParts(doc: DocumentDoc, segments: number[]): number[] {
  const have = new Set(segments);
  const total = segmentCount({ objectId: '', plaintextSize: doc.sizeBytes });
  const parts: number[] = [];
  for (let p = 0; p < partCount(doc.sizeBytes); p += 1) {
    let complete = true;
    for (let s = p * SEGMENTS_PER_PART; s < Math.min(total, (p + 1) * SEGMENTS_PER_PART); s += 1) {
      if (!have.has(s)) complete = false;
    }
    if (complete) parts.push(p);
  }
  return parts;
}

/**
 * Upload sessions. The browser declares the file, sends it in 8 MB parts (in any order,
 * each with its SHA-256), then finishes with the SHA-256 of the whole file. Each part is
 * encrypted as it arrives; plaintext never reaches the database or disk.
 */
export function uploadRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAuth(ctx));

  router.post('/', async (req, res) => {
    const auth = authOf(req);
    const sizeBytes = (req.body as { sizeBytes?: unknown } | undefined)?.sizeBytes;
    if (typeof sizeBytes === 'number' && sizeBytes > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, 'too_large', { maxBytes: MAX_UPLOAD_BYTES });
    }
    const body = parse(createUpload, req.body);
    const fileName = cleanFileName(body.fileName);
    const format = formatFromFileName(fileName);
    if (!format) throw new HttpError(415, 'unsupported_format');

    let folderId: ObjectId | null = null;
    let replaces: ObjectId | null = null;
    if (body.replacesId) {
      replaces = objectId(body.replacesId);
      const target = await auth.scope.documents.findOne(
        { _id: replaces, deletedAt: null },
        { projection: { status: 1, folderId: 1 } },
      );
      if (!target) throw new HttpError(404, 'not_found');
      if (target.status !== 'ready') throw new HttpError(409, 'not_ready');
      // One newer file at a time, so two uploads cannot race to become the next version.
      const pending = await auth.scope.documents.countDocuments(
        { replaces, deletedAt: null, status: { $in: ['uploading', 'queued', 'processing'] } },
        { limit: 1 },
      );
      if (pending > 0) throw new HttpError(409, 'new_version_in_progress');
      folderId = target.folderId;
    } else if (body.folderId) {
      folderId = objectId(body.folderId);
      if (!(await auth.scope.folders.findOne({ _id: folderId }))) {
        throw new HttpError(404, 'folder_not_found');
      }
    }
    const open = await auth.scope.documents.countDocuments({ status: 'uploading' });
    if (open >= MAX_OPEN_UPLOADS) throw new HttpError(429, 'too_many_uploads');

    const keys = await keysFor(ctx, auth.userId);
    const id = new ObjectId();
    const { dek, wrappedDek } = newDocumentKey(keys, id);
    wipe(dek);
    const now = new Date();
    const session = ctx.mongo.client.startSession();
    try {
      await session.withTransaction(async () => {
        const fileId = await createEncryptedFile(
          ctx.mongo.db,
          { userId: auth.userId, objectId: id.toHexString(), plaintextSize: body.sizeBytes },
          session,
        );
        await auth.scope.documents.insertOne(
          {
            _id: id,
            folderId,
            labelIds: [],
            titleEnc: encryptDocField(keys, id, 'titleEnc', titleFrom(fileName)),
            fileNameEnc: encryptDocField(keys, id, 'fileNameEnc', fileName),
            mimeType: MIME_TYPES[format],
            format,
            sizeBytes: body.sizeBytes,
            contentHmac: null,
            pageCount: null,
            status: 'uploading',
            processing: { stage: null, progress: 0, ocrPages: 0, error: null, attempts: 0 },
            encryption: {
              wrappedDek,
              alg: 'AES-256-GCM',
              segmentBytes: ENCRYPTION_SEGMENT_BYTES,
              keyVersion: 1,
            },
            storage: { provider: 'gridfs', fileId },
            currentVersionId: null,
            replaces,
            deletedAt: null,
            purgeAfter: null,
            createdAt: now,
            updatedAt: now,
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }

    res.status(201).json({
      uploadId: id.toHexString(),
      format,
      partBytes: UPLOAD_PART_BYTES,
      partCount: partCount(body.sizeBytes),
      expiresAt: new Date(now.getTime() + UPLOAD_TTL_MS),
    });
  });

  /** Which parts have arrived, so an interrupted upload can resume. */
  router.get('/:id', async (req, res) => {
    const auth = authOf(req);
    const doc = await openUpload(auth.scope, objectId(req.params.id));
    const segments = await storedSegments(ctx.mongo.db, (await fileOf(ctx, doc))._id);
    res.json({
      uploadId: doc._id.toHexString(),
      partCount: partCount(doc.sizeBytes),
      receivedParts: receivedParts(doc, segments),
    });
  });

  router.put(
    '/:id/parts/:n',
    express.raw({ type: () => true, limit: UPLOAD_PART_BYTES }),
    async (req: Request, res) => {
      const auth = authOf(req);
      const doc = await openUpload(auth.scope, objectId(req.params.id));
      const n = Number(req.params.n);
      if (!Number.isInteger(n) || n < 0 || n >= partCount(doc.sizeBytes)) {
        throw new HttpError(400, 'invalid_part');
      }
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (body.length !== partLength(doc.sizeBytes, n)) {
        throw new HttpError(400, 'part_size_mismatch', {
          expectedBytes: partLength(doc.sizeBytes, n),
        });
      }
      const claimed = req.get('x-part-sha256')?.toLowerCase() ?? '';
      if (!SHA256_HEX.test(claimed)) throw new HttpError(400, 'part_checksum_required');
      if (!sameHex(createHash('sha256').update(body).digest('hex'), claimed)) {
        throw new HttpError(400, 'part_checksum_mismatch');
      }
      if (n === 0 && !bytesMatchFormat(doc.format, body)) {
        await removeUpload(ctx, auth.scope, doc);
        throw new HttpError(415, 'content_mismatch');
      }
      if (n > 0 && isTextFormat(doc.format) && body.includes(0)) {
        await removeUpload(ctx, auth.scope, doc);
        throw new HttpError(415, 'content_mismatch');
      }

      const keys = await keysFor(ctx, auth.userId);
      const dek = documentKey(keys, doc);
      try {
        await writeSegments(ctx.mongo.db, await fileOf(ctx, doc), dek, n * SEGMENTS_PER_PART, body);
      } finally {
        wipe(dek);
        body.fill(0);
      }
      res.status(204).end();
    },
  );

  router.post('/:id/complete', async (req, res) => {
    const auth = authOf(req);
    const { sha256 } = parse(completeUpload, req.body);
    const doc = await openUpload(auth.scope, objectId(req.params.id));
    const file = await fileOf(ctx, doc);
    const segments = await storedSegments(ctx.mongo.db, file._id);
    const received = receivedParts(doc, segments);
    if (received.length !== partCount(doc.sizeBytes)) {
      const have = new Set(received);
      const missing = [...Array(partCount(doc.sizeBytes)).keys()].filter((p) => !have.has(p));
      throw new HttpError(409, 'parts_missing', { missingParts: missing.slice(0, 50) });
    }

    // Decrypt everything once: proves every segment opens, and checks the whole-file hash.
    const keys = await keysFor(ctx, auth.userId);
    const dek = documentKey(keys, doc);
    const hash = createHash('sha256');
    const text = isTextFormat(doc.format) ? new TextChecker() : null;
    try {
      for await (const piece of readDecrypted(ctx.mongo.db, file, dek)) {
        hash.update(piece);
        text?.push(piece);
        piece.fill(0);
      }
    } finally {
      wipe(dek);
    }
    if (!sameHex(hash.digest('hex'), sha256)) throw new HttpError(400, 'checksum_mismatch');
    if (text && !text.end()) {
      await removeUpload(ctx, auth.scope, doc);
      throw new HttpError(415, 'content_mismatch');
    }

    const hmac = contentHmac(keys.blind, sha256);
    const duplicate = await auth.scope.documents.findOne(
      { contentHmac: hmac, deletedAt: null, _id: { $ne: doc._id } },
      { projection: { _id: 1 } },
    );
    await markComplete(ctx.mongo.db, file._id);
    const updated = await auth.scope.documents.findOneAndUpdate(
      { _id: doc._id, status: 'uploading' },
      { $set: { status: 'queued', contentHmac: hmac, updatedAt: new Date() } },
    );
    if (!updated) throw new HttpError(409, 'upload_finished');
    await audit(ctx, req, {
      action: 'document.uploaded',
      actorId: auth.userId,
      targetType: 'document',
      targetId: doc._id.toHexString(),
      meta: { format: doc.format, sizeBytes: doc.sizeBytes },
    });
    const queued = await queueIngest(ctx, auth.scope, updated, 'upload');

    res.json({
      document: documentView(keys, queued),
      duplicateOf: duplicate?._id.toHexString() ?? null,
    });
  });

  /** Cancels an unfinished upload and removes what was stored. */
  router.delete('/:id', async (req, res) => {
    const auth = authOf(req);
    const doc = await openUpload(auth.scope, objectId(req.params.id));
    await removeUpload(ctx, auth.scope, doc);
    res.status(204).end();
  });

  return router;
}

/**
 * Hands the document to the worker. If the queue cannot take it, the document is marked
 * failed straight away so the user can retry instead of waiting forever.
 */
async function queueIngest(
  ctx: AppContext,
  scope: UserScope,
  doc: WithId<DocumentDoc>,
  reason: string,
): Promise<WithId<DocumentDoc>> {
  const id = doc._id.toHexString();
  try {
    await ctx.jobs.enqueue(
      'ingest',
      { documentId: id, userId: scope.userId.toHexString() },
      { dedupeKey: `ingest-${id}-${reason}` },
    );
    return doc;
  } catch (err) {
    ctx.log.error('could not queue ingest', {
      documentId: id,
      type: err instanceof Error ? err.name : typeof err,
    });
    const failed = await scope.documents.findOneAndUpdate(
      { _id: doc._id, status: 'queued' },
      {
        $set: { status: 'failed', 'processing.error': 'queue_unavailable', updatedAt: new Date() },
      },
    );
    return failed ?? doc;
  }
}

const FINAL_STATUSES = new Set<DocumentDoc['status']>(['ready', 'failed']);
const EVENTS_MAX_MS = 30 * 60 * 1000;
const HEARTBEAT_MS = 25 * 1000;

function statusView(
  doc: Pick<DocumentDoc, 'status' | 'processing' | 'pageCount' | 'updatedAt'> & { _id: ObjectId },
) {
  return {
    id: doc._id.toHexString(),
    status: doc.status,
    processing: {
      stage: doc.processing.stage,
      progress: doc.processing.progress,
      error: doc.processing.error,
    },
    pageCount: doc.pageCount,
    updatedAt: doc.updatedAt,
  };
}

const searchBody = z.object({ query: z.string().trim().min(2).max(200) }).strict();

const listQuery = z.object({
  folderId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.iso.datetime().optional(),
});

function asciiFallback(name: string): string {
  return name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
}

const updateDocument = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    folderId: z.string().nullable().optional(),
    labelIds: z
      .array(z.string().regex(/^[0-9a-f]{24}$/))
      .max(20)
      .optional(),
  })
  .strict();

export function documentRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAuth(ctx));

  /**
   * Searches titles and text. POST, so search words never sit in a URL or a request log.
   */
  router.post('/search', async (req, res) => {
    const auth = authOf(req);
    const { query } = parse(searchBody, req.body);
    const keys = await keysFor(ctx, auth.userId);
    res.set('Cache-Control', 'no-store').json({
      results: await searchDocuments(auth.scope, keys, query),
    });
  });

  router.get('/', async (req, res) => {
    const auth = authOf(req);
    const q = parse(listQuery, req.query);
    // Newer files being read for an existing document are not documents of their own.
    const filter: Record<string, unknown> = {
      deletedAt: null,
      status: { $ne: 'uploading' },
      replaces: null,
    };
    if (q.folderId !== undefined)
      filter.folderId = q.folderId === 'root' ? null : objectId(q.folderId);
    if (q.before) filter.updatedAt = { $lt: new Date(q.before) };
    const rows = await auth.scope.documents
      .find(filter, { sort: { updatedAt: -1 }, limit: q.limit })
      .toArray();
    const keys = await keysFor(ctx, auth.userId);
    res.json({ documents: rows.map((d) => documentView(keys, d)) });
  });

  router.get('/:id', async (req, res) => {
    const auth = authOf(req);
    const doc = await auth.scope.documents.findOne({
      _id: objectId(req.params.id),
      deletedAt: null,
    });
    if (!doc) throw new HttpError(404, 'not_found');
    res.json({ document: documentView(await keysFor(ctx, auth.userId), doc) });
  });

  /**
   * Live processing status as server-sent events. Sends the current state, then every
   * change, and ends once the document is ready or failed (or after 30 minutes; the
   * browser's EventSource reconnects by itself).
   */
  router.get('/:id/events', async (req, res) => {
    const auth = authOf(req);
    const id = objectId(req.params.id);
    const session = ctx.mongo.client.startSession();
    let doc: WithId<DocumentDoc> | null;
    try {
      doc = await auth.scope.documents.findOne(
        { _id: id, deletedAt: null },
        { session, projection: { status: 1, processing: 1, pageCount: 1, updatedAt: 1 } },
      );
    } finally {
      await session.endSession();
    }
    if (!doc) throw new HttpError(404, 'not_found');

    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    let last = '';
    const send = (view: ReturnType<typeof statusView>) => {
      const data = JSON.stringify(view);
      // A change to a field the browser does not see would repeat the same event.
      if (data === last) return;
      last = data;
      res.write(`event: status\ndata: ${data}\n\n`);
    };
    send(statusView(doc));
    if (FINAL_STATUSES.has(doc.status)) {
      res.end();
      return;
    }

    // Start from the moment of the read above, so no change in between is missed.
    const startAt = session.operationTime;
    const stream = collection(ctx.mongo.db, 'documents').watch<DocumentDoc>(
      [
        {
          $match: {
            'documentKey._id': id,
            'fullDocument.userId': auth.userId,
            operationType: { $in: ['update', 'replace'] },
          },
        },
        {
          $project: {
            'fullDocument._id': 1,
            'fullDocument.status': 1,
            'fullDocument.processing': 1,
            'fullDocument.pageCount': 1,
            'fullDocument.updatedAt': 1,
            'fullDocument.deletedAt': 1,
          },
        },
      ],
      { fullDocument: 'updateLookup', ...(startAt ? { startAtOperationTime: startAt } : {}) },
    );
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    const limit = setTimeout(() => void stop(), EVENTS_MAX_MS);
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      clearInterval(heartbeat);
      clearTimeout(limit);
      await stream.close().catch(() => undefined);
      res.end();
    };
    req.on('close', () => void stop());

    try {
      for await (const change of stream) {
        if (!('fullDocument' in change) || !change.fullDocument) continue;
        const current = change.fullDocument;
        if (current.deletedAt) break;
        send(statusView(current));
        if (FINAL_STATUSES.has(current.status)) break;
      }
    } catch (err) {
      if (!stopped) {
        ctx.log.warn('status stream ended', { type: err instanceof Error ? err.name : typeof err });
      }
    } finally {
      await stop();
    }
  });

  /** Queues a failed document for processing again. */
  router.post('/:id/retry', async (req, res) => {
    const auth = authOf(req);
    const id = objectId(req.params.id);
    const doc = await auth.scope.documents.findOneAndUpdate(
      { _id: id, deletedAt: null, status: 'failed' },
      {
        $set: {
          status: 'queued',
          'processing.stage': null,
          'processing.progress': 0,
          'processing.error': null,
          'processing.attempts': 0,
          updatedAt: new Date(),
        },
      },
    );
    if (!doc) {
      const exists = await auth.scope.documents.findOne(
        { _id: id, deletedAt: null },
        { projection: { _id: 1 } },
      );
      throw exists ? new HttpError(409, 'not_failed') : new HttpError(404, 'not_found');
    }
    await audit(ctx, req, {
      action: 'document.retry',
      actorId: auth.userId,
      targetType: 'document',
      targetId: id.toHexString(),
    });
    const queued = await queueIngest(ctx, auth.scope, doc, `retry-${Date.now()}`);
    res.json({ document: documentView(await keysFor(ctx, auth.userId), queued) });
  });

  /** The current version's text as Markdown, with `<!-- page: N -->` markers. */
  router.get('/:id/content', async (req, res) => {
    const auth = authOf(req);
    const doc = await auth.scope.documents.findOne({
      _id: objectId(req.params.id),
      deletedAt: null,
    });
    if (!doc) throw new HttpError(404, 'not_found');
    if (!doc.currentVersionId) throw new HttpError(409, 'not_ready', { status: doc.status });
    const version = await auth.scope.documentVersions.findOne({
      _id: doc.currentVersionId,
      documentId: doc._id,
    });
    if (!version) throw new HttpError(404, 'not_found');

    const dek = documentKey(await keysFor(ctx, auth.userId), doc);
    res.set({
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Length': String(version.sizeBytes),
      'Cache-Control': 'no-store',
      'X-Version-Id': version._id.toHexString(),
      'X-Version-No': String(version.versionNo),
    });
    try {
      await pipeline(Readable.from(readVersion(ctx.mongo.db, version, dek)), res);
    } catch (err) {
      ctx.log.error('content read failed', {
        type: err instanceof Error ? err.name : typeof err,
        documentId: doc._id.toHexString(),
      });
      res.destroy();
    } finally {
      wipe(dek);
    }
  });

  /**
   * One indexed passage, for a citation: its text (page markers removed), the page it
   * starts on, and whether it belongs to the current version. Passages of older
   * versions are removed once the new text is indexed, so a stale citation gets 404.
   */
  router.get('/:id/passages/:chunkId', async (req, res) => {
    const auth = authOf(req);
    const doc = await auth.scope.documents.findOne({
      _id: objectId(req.params.id),
      deletedAt: null,
    });
    if (!doc) throw new HttpError(404, 'not_found');
    const chunk = await auth.scope.documentChunks.findOne({
      _id: objectId(req.params.chunkId),
      documentId: doc._id,
    });
    if (!chunk) throw new HttpError(404, 'not_found');
    const keys = await keysFor(ctx, auth.userId);
    const dek = documentKey(keys, doc);
    try {
      const text = decryptText(dek, chunk.textEnc, {
        collection: 'documentChunks',
        id: chunk._id.toHexString(),
        field: 'textEnc',
      });
      res.set('Cache-Control', 'no-store').json({
        passage: {
          documentId: doc._id.toHexString(),
          title: documentView(keys, doc).title,
          text: text.replace(/<!-- page: \d+ -->\n*/g, '').trim(),
          page: chunk.pageStart,
          current: doc.currentVersionId?.equals(chunk.versionId) ?? false,
        },
      });
    } finally {
      wipe(dek);
    }
  });

  /** The original file, decrypted as it streams out. */
  router.get('/:id/download', async (req, res) => {
    const auth = authOf(req);
    const doc = await auth.scope.documents.findOne({
      _id: objectId(req.params.id),
      deletedAt: null,
      status: { $ne: 'uploading' },
    });
    if (!doc) throw new HttpError(404, 'not_found');
    const file = await fileOf(ctx, doc);
    const keys = await keysFor(ctx, auth.userId);
    const fileName = documentView(keys, doc).fileName;
    const dek = documentKey(keys, doc);

    res.set({
      'Content-Type': MIME_TYPES[doc.format],
      'Content-Length': String(doc.sizeBytes),
      'Content-Disposition': `attachment; filename="${asciiFallback(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Cache-Control': 'no-store',
    });
    try {
      await pipeline(Readable.from(readDecrypted(ctx.mongo.db, file, dek)), res);
    } catch (err) {
      // Headers are already sent: all that can be done is cut the response short.
      ctx.log.error('download failed', {
        type: err instanceof Error ? err.name : typeof err,
        documentId: doc._id.toHexString(),
      });
      res.destroy();
    } finally {
      wipe(dek);
    }
  });

  /** Rename, move to a folder (null for the top level), or set labels. */
  router.patch('/:id', async (req, res) => {
    const auth = authOf(req);
    const body = parse(updateDocument, req.body);
    const id = objectId(req.params.id);
    const doc = await auth.scope.documents.findOne({ _id: id, deletedAt: null });
    if (!doc || doc.status === 'uploading') throw new HttpError(404, 'not_found');
    const keys = await keysFor(ctx, auth.userId);
    const set: Record<string, unknown> = { updatedAt: new Date() };
    if (body.title !== undefined) set.titleEnc = encryptDocField(keys, id, 'titleEnc', body.title);
    if (body.folderId !== undefined) {
      const folderId = body.folderId === null ? null : objectId(body.folderId);
      if (folderId && !(await auth.scope.folders.findOne({ _id: folderId }))) {
        throw new HttpError(404, 'folder_not_found');
      }
      set.folderId = folderId;
    }
    if (body.labelIds !== undefined) {
      const user = await auth.scope.self.get({ projection: { labels: 1 } });
      const known = new Set(user?.labels.map((l) => l._id.toHexString()));
      if (!body.labelIds.every((l) => known.has(l))) throw new HttpError(404, 'label_not_found');
      set.labelIds = [...new Set(body.labelIds)].map((l) => new ObjectId(l));
    }
    const updated = await auth.scope.documents.findOneAndUpdate(
      { _id: id, deletedAt: null },
      { $set: set },
    );
    if (!updated) throw new HttpError(404, 'not_found');
    res.json({ document: documentView(keys, updated) });
  });

  /**
   * Deletes a document: hidden at once, and purged for good (data and key) after
   * PURGE_AFTER_DAYS by the nightly job.
   */
  router.delete('/:id', async (req, res) => {
    const auth = authOf(req);
    const id = objectId(req.params.id);
    const now = new Date();
    const purgeAfter = new Date(now.getTime() + ctx.env.PURGE_AFTER_DAYS * 24 * 60 * 60 * 1000);
    const doc = await auth.scope.documents.findOneAndUpdate(
      { _id: id, deletedAt: null, status: { $ne: 'uploading' } },
      { $set: { deletedAt: now, purgeAfter, updatedAt: now } },
    );
    if (!doc) throw new HttpError(404, 'not_found');
    // A newer file still being read for it goes too.
    await auth.scope.documents.updateMany(
      { replaces: id, deletedAt: null },
      { $set: { deletedAt: now, purgeAfter: now, updatedAt: now } },
    );
    await audit(ctx, req, {
      action: 'document.deleted',
      actorId: auth.userId,
      targetType: 'document',
      targetId: id.toHexString(),
      meta: { purgeAfter },
    });
    res.status(200).json({ deleted: true, purgeAfter });
  });

  return router;
}
