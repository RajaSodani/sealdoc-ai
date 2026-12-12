import { decryptText, encryptText, nameHmac, type FieldContext } from '@sealdoc/crypto';
import { ObjectId, type FolderDoc, type UserScope, type WithId } from '@sealdoc/db';
import { Router } from 'express';
import { MongoServerError } from 'mongodb';
import { z } from 'zod';
import { authOf, requireAuth } from '../auth/middleware';
import type { AppContext } from '../context';
import { keysFor, type UserKeys } from '../documents/keys';
import { HttpError, parse } from '../http/errors';

const hexId = z.string().regex(/^[0-9a-f]{24}$/);
const name = z.string().trim().min(1).max(100);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
/** Folders nest at most this deep, so a path always fits on screen. */
const MAX_DEPTH = 8;
const MAX_LABELS = 50;

function folderField(id: ObjectId): FieldContext {
  return { collection: 'folders', id: id.toHexString(), field: 'nameEnc' };
}
function labelField(userId: ObjectId, id: ObjectId): FieldContext {
  return {
    collection: 'users',
    id: `${userId.toHexString()}/labels/${id.toHexString()}`,
    field: 'nameEnc',
  };
}

function idOf(value: unknown): ObjectId {
  if (typeof value !== 'string' || !/^[0-9a-f]{24}$/.test(value))
    throw new HttpError(404, 'not_found');
  return new ObjectId(value);
}

function folderView(keys: UserKeys, f: WithId<FolderDoc>) {
  return {
    id: f._id.toHexString(),
    parentId: f.parentId?.toHexString() ?? null,
    name: decryptText(keys.fields, f.nameEnc, folderField(f._id)),
    createdAt: f.createdAt,
  };
}

/** Ids of a folder's ancestors, nearest first; refuses loops. */
async function ancestors(scope: UserScope, id: ObjectId | null): Promise<ObjectId[]> {
  const out: ObjectId[] = [];
  let at = id;
  while (at) {
    if (out.length > MAX_DEPTH) throw new HttpError(400, 'too_deep');
    const f = await scope.folders.findOne({ _id: at }, { projection: { parentId: 1 } });
    if (!f) throw new HttpError(404, 'folder_not_found');
    out.push(at);
    at = f.parentId;
  }
  return out;
}

function duplicate(err: unknown): never {
  if (err instanceof MongoServerError && err.code === 11000) throw new HttpError(409, 'name_taken');
  throw err;
}

/** Folders (nested, names encrypted) and labels (on the user record, names encrypted). */
export function libraryRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAuth(ctx));

  router.get('/folders', async (req, res) => {
    const auth = authOf(req);
    const keys = await keysFor(ctx, auth.userId);
    const rows = await auth.scope.folders.find({}, { limit: 2000 }).toArray();
    res.json({ folders: rows.map((f) => folderView(keys, f)) });
  });

  router.post('/folders', async (req, res) => {
    const auth = authOf(req);
    const body = parse(
      z.object({ name, parentId: hexId.nullable().default(null) }).strict(),
      req.body,
    );
    const parentId = body.parentId ? new ObjectId(body.parentId) : null;
    if ((await ancestors(auth.scope, parentId)).length >= MAX_DEPTH)
      throw new HttpError(400, 'too_deep');
    const keys = await keysFor(ctx, auth.userId);
    const id = new ObjectId();
    const row = {
      _id: id,
      parentId,
      nameEnc: encryptText(keys.fields, body.name, folderField(id)),
      nameHmac: nameHmac(keys.blind, body.name),
      createdAt: new Date(),
    };
    await auth.scope.folders.insertOne(row).catch(duplicate);
    res.status(201).json({ folder: folderView(keys, { ...row, userId: auth.userId }) });
  });

  router.patch('/folders/:id', async (req, res) => {
    const auth = authOf(req);
    const id = idOf(req.params.id);
    const body = parse(
      z.object({ name: name.optional(), parentId: hexId.nullable().optional() }).strict(),
      req.body,
    );
    const keys = await keysFor(ctx, auth.userId);
    const set: Partial<FolderDoc> = {};
    if (body.name !== undefined) {
      set.nameEnc = encryptText(keys.fields, body.name, folderField(id));
      set.nameHmac = nameHmac(keys.blind, body.name);
    }
    if (body.parentId !== undefined) {
      const parentId = body.parentId ? new ObjectId(body.parentId) : null;
      const chain = await ancestors(auth.scope, parentId);
      // Moving a folder into itself or one of its own subfolders would make a loop.
      if (chain.some((a) => a.equals(id))) throw new HttpError(400, 'folder_loop');
      if (chain.length >= MAX_DEPTH) throw new HttpError(400, 'too_deep');
      set.parentId = parentId;
    }
    const updated = await auth.scope.folders
      .findOneAndUpdate({ _id: id }, { $set: set })
      .catch(duplicate);
    if (!updated) throw new HttpError(404, 'not_found');
    res.json({ folder: folderView(keys, updated) });
  });

  /** Only empty folders can be deleted, so nothing is lost by accident. */
  router.delete('/folders/:id', async (req, res) => {
    const auth = authOf(req);
    const id = idOf(req.params.id);
    const [docs, subfolders] = await Promise.all([
      auth.scope.documents.countDocuments({ folderId: id, deletedAt: null }),
      auth.scope.folders.countDocuments({ parentId: id }),
    ]);
    if (docs + subfolders > 0) throw new HttpError(409, 'folder_not_empty');
    // Deleted documents waiting for purge move to the top level.
    await auth.scope.documents.updateMany({ folderId: id }, { $set: { folderId: null } });
    const out = await auth.scope.folders.deleteOne({ _id: id });
    if (out.deletedCount === 0) throw new HttpError(404, 'not_found');
    res.json({ deleted: true });
  });

  router.get('/labels', async (req, res) => {
    const auth = authOf(req);
    const keys = await keysFor(ctx, auth.userId);
    const user = await auth.scope.self.get({ projection: { labels: 1 } });
    res.json({
      labels: (user?.labels ?? []).map((l) => ({
        id: l._id.toHexString(),
        name: decryptText(keys.fields, l.nameEnc, labelField(auth.userId, l._id)),
        color: l.color,
      })),
    });
  });

  router.post('/labels', async (req, res) => {
    const auth = authOf(req);
    const body = parse(z.object({ name, color: color.default('#64748b') }).strict(), req.body);
    const keys = await keysFor(ctx, auth.userId);
    const id = new ObjectId();
    const hmac = nameHmac(keys.blind, body.name);
    await auth.scope.self.update({
      $push: {
        labels: {
          _id: id,
          nameEnc: encryptText(keys.fields, body.name, labelField(auth.userId, id)),
          nameHmac: hmac,
          color: body.color,
        },
      },
    } as never);
    // Check after: two requests at once could both pass a check made before.
    const user = await auth.scope.self.get({ projection: { labels: 1 } });
    const labels = user?.labels ?? [];
    if (labels.filter((l) => l.nameHmac === hmac).length > 1 || labels.length > MAX_LABELS) {
      await auth.scope.self.update({ $pull: { labels: { _id: id } } } as never);
      throw new HttpError(409, labels.length > MAX_LABELS ? 'too_many_labels' : 'name_taken');
    }
    res.status(201).json({ label: { id: id.toHexString(), name: body.name, color: body.color } });
  });

  router.delete('/labels/:id', async (req, res) => {
    const auth = authOf(req);
    const id = idOf(req.params.id);
    await auth.scope.self.update({ $pull: { labels: { _id: id } } } as never);
    await auth.scope.documents.updateMany({ labelIds: id }, { $pull: { labelIds: id } } as never);
    res.json({ deleted: true });
  });

  return router;
}
