import { wipe } from '@sealdoc/crypto';
import {
  ObjectId,
  type DocumentDoc,
  type DocumentVersionDoc,
  type UserScope,
  type WithId,
} from '@sealdoc/db';
import { deleteVersion, readVersion, readVersionText, saveVersion } from '@sealdoc/storage';
import { MAX_EDIT_BYTES } from '@sealdoc/shared';
import express, { Router, type RequestHandler } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { MongoServerError } from 'mongodb';
import { audit } from '../audit';
import { authOf, requireAuth } from '../auth/middleware';
import type { AppContext } from '../context';
import { HttpError } from '../http/errors';
import { documentKey, keysFor } from './keys';

/**
 * Saves a new version and makes it current, but only if the document is still on
 * `expectedCurrent`; otherwise the new version is removed and null returned (someone
 * else changed the document first). Queues re-chunking of the new text.
 */
export async function createVersion(
  ctx: AppContext,
  scope: UserScope,
  doc: WithId<DocumentDoc>,
  dek: Buffer,
  input: {
    content: string;
    source: DocumentVersionDoc['source'];
    fromMessageId: ObjectId | null;
    expectedCurrent: ObjectId;
  },
): Promise<{ id: ObjectId; versionNo: number } | null> {
  const last = await scope.documentVersions.findOne(
    { documentId: doc._id },
    { sort: { versionNo: -1 }, projection: { versionNo: 1 } },
  );
  const versionNo = (last?.versionNo ?? 0) + 1;
  const id = new ObjectId();
  try {
    await saveVersion(ctx.mongo.db, scope, dek, {
      _id: id,
      documentId: doc._id,
      versionNo,
      source: input.source,
      fromMessageId: input.fromMessageId,
      content: input.content,
    });
  } catch (err) {
    if (err instanceof MongoServerError && err.code === 11000) return null;
    throw err;
  }
  const moved = await scope.documents.updateOne(
    { _id: doc._id, deletedAt: null, currentVersionId: input.expectedCurrent },
    {
      $set: {
        currentVersionId: id,
        updatedAt: new Date(),
        'processing.stage': 'chunk',
        'processing.progress': 0,
      },
    },
  );
  if (moved.modifiedCount === 0) {
    await deleteVersion(ctx.mongo.db, scope, { _id: id, contentFileId: null });
    return null;
  }
  try {
    await ctx.jobs.enqueue(
      'reindex',
      {
        documentId: doc._id.toHexString(),
        userId: scope.userId.toHexString(),
        versionId: id.toHexString(),
      },
      { dedupeKey: `reindex-${id.toHexString()}` },
    );
  } catch {
    // The text is saved; chat keeps using the earlier chunks until a retry re-indexes.
    ctx.log.warn('reindex not queued', { documentId: doc._id.toHexString() });
  }
  return { id, versionNo };
}

function idOf(value: unknown): ObjectId {
  if (typeof value !== 'string' || !/^[0-9a-f]{24}$/.test(value))
    throw new HttpError(404, 'not_found');
  return new ObjectId(value);
}

/**
 * Reads a hand-edited document body: raw bytes, so text that is not valid UTF-8 is
 * refused rather than silently changed. Too large gives `edit_too_large`.
 */
const editBody: RequestHandler = (req, res, next) => {
  express.raw({ type: 'text/markdown', limit: MAX_EDIT_BYTES })(req, res, (err?: unknown) => {
    if ((err as { status?: number } | undefined)?.status === 413) {
      next(new HttpError(413, 'edit_too_large', { maxBytes: MAX_EDIT_BYTES }));
      return;
    }
    next(err);
  });
};

/** Version history: list, read one, restore an older one, and save a hand edit. */
export function versionRoutes(ctx: AppContext): Router {
  const router = Router({ mergeParams: true });
  router.use(requireAuth(ctx));

  const load = async (scope: UserScope, id: unknown) => {
    const doc = await scope.documents.findOne({ _id: idOf(id), deletedAt: null });
    if (!doc) throw new HttpError(404, 'not_found');
    return doc;
  };
  const versionNo = (raw: unknown) => {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) throw new HttpError(404, 'not_found');
    return n;
  };

  router.get('/:id/versions', async (req, res) => {
    const auth = authOf(req);
    const doc = await load(auth.scope, req.params.id);
    const rows = await auth.scope.documentVersions
      .find({ documentId: doc._id }, { sort: { versionNo: -1 }, projection: { contentEnc: 0 } })
      .toArray();
    res.json({
      versions: rows.map((v) => ({
        id: v._id.toHexString(),
        versionNo: v.versionNo,
        source: v.source,
        sizeBytes: v.sizeBytes,
        fromMessageId: v.fromMessageId?.toHexString() ?? null,
        current: doc.currentVersionId?.equals(v._id) ?? false,
        createdAt: v.createdAt,
      })),
    });
  });

  router.get('/:id/versions/:no/content', async (req, res) => {
    const auth = authOf(req);
    const doc = await load(auth.scope, req.params.id);
    const version = await auth.scope.documentVersions.findOne({
      documentId: doc._id,
      versionNo: versionNo(req.params.no),
    });
    if (!version) throw new HttpError(404, 'not_found');
    const dek = documentKey(await keysFor(ctx, auth.userId), doc);
    res.set({
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Version-Id': version._id.toHexString(),
      'X-Version-No': String(version.versionNo),
    });
    try {
      await pipeline(Readable.from(readVersion(ctx.mongo.db, version, dek)), res);
    } catch {
      res.destroy();
    } finally {
      wipe(dek);
    }
  });

  /** Undo: copies an older version's text into a new current version. */
  router.post('/:id/versions/:no/restore', async (req, res) => {
    const auth = authOf(req);
    const doc = await load(auth.scope, req.params.id);
    if (!doc.currentVersionId) throw new HttpError(409, 'not_ready');
    const version = await auth.scope.documentVersions.findOne({
      documentId: doc._id,
      versionNo: versionNo(req.params.no),
    });
    if (!version) throw new HttpError(404, 'not_found');
    if (version._id.equals(doc.currentVersionId)) throw new HttpError(409, 'already_current');
    const dek = documentKey(await keysFor(ctx, auth.userId), doc);
    try {
      const created = await createVersion(ctx, auth.scope, doc, dek, {
        content: await readVersionText(ctx.mongo.db, version, dek),
        source: 'manual',
        fromMessageId: null,
        expectedCurrent: doc.currentVersionId,
      });
      if (!created) throw new HttpError(409, 'document_changed');
      await audit(ctx, req, {
        action: 'document.version_restored',
        actorId: auth.userId,
        targetType: 'document',
        targetId: doc._id.toHexString(),
        meta: { from: version.versionNo, to: created.versionNo },
      });
      res.status(201).json({ versionId: created.id.toHexString(), versionNo: created.versionNo });
    } finally {
      wipe(dek);
    }
  });

  /**
   * Saves text edited by hand as a new current version, then re-indexes it. `If-Match`
   * names the version the edit started from: if the document moved on since (an accepted
   * AI edit, a restore, another tab), nothing is saved and 409 `document_changed` comes back.
   */
  router.put('/:id/content', editBody, async (req, res) => {
    const auth = authOf(req);
    const doc = await load(auth.scope, req.params.id);
    if (!doc.currentVersionId) throw new HttpError(409, 'not_ready');
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'unsupported_media_type');
    const base = req.get('If-Match')?.replace(/"/g, '').trim();
    if (!base) throw new HttpError(428, 'version_required');
    if (base !== doc.currentVersionId.toHexString()) throw new HttpError(409, 'document_changed');

    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(req.body);
    } catch {
      throw new HttpError(400, 'invalid_text');
    }
    if (text.trim() === '') throw new HttpError(400, 'empty_document');

    const current = await auth.scope.documentVersions.findOne({ _id: doc.currentVersionId });
    if (!current) throw new HttpError(409, 'not_ready');
    const dek = documentKey(await keysFor(ctx, auth.userId), doc);
    try {
      if (
        current.sizeBytes === req.body.length &&
        (await readVersionText(ctx.mongo.db, current, dek)) === text
      ) {
        throw new HttpError(400, 'no_changes');
      }
      const created = await createVersion(ctx, auth.scope, doc, dek, {
        content: text,
        source: 'edit',
        fromMessageId: null,
        expectedCurrent: doc.currentVersionId,
      });
      if (!created) throw new HttpError(409, 'document_changed');
      await audit(ctx, req, {
        action: 'document.edited',
        actorId: auth.userId,
        targetType: 'document',
        targetId: doc._id.toHexString(),
        meta: { from: current.versionNo, to: created.versionNo, bytes: req.body.length },
      });
      res.status(201).json({ versionId: created.id.toHexString(), versionNo: created.versionNo });
    } finally {
      wipe(dek);
    }
  });

  return router;
}
