import type {
  AggregateOptions,
  ClientSession,
  Collection,
  CountDocumentsOptions,
  Db,
  DeleteResult,
  Document,
  Filter,
  FindOptions,
  InsertOneResult,
  ObjectId,
  OptionalUnlessRequiredId,
  UpdateFilter,
  UpdateOptions,
  UpdateResult,
  WithId,
} from 'mongodb';
import { collection, type CollectionTypes, type UserOwnedName } from './collections';
import type { UserDoc } from './types';

/** A query or update that could read or change another user's data. */
export class ScopeViolationError extends Error {
  constructor(reason: string) {
    super(`Refused by user scope: ${reason}`);
    this.name = 'ScopeViolationError';
  }
}

/** Server-side JavaScript can see past any filter, so it is never allowed. */
const BANNED_QUERY_OPERATORS = new Set(['$where', '$function', '$accumulator']);
/** Stages that read other collections without the user filter, or write elsewhere. */
const BANNED_STAGES = new Set([
  '$lookup',
  '$graphLookup',
  '$unionWith',
  '$out',
  '$merge',
  '$documents',
]);

function assertSafeFilter(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(assertSafeFilter);
    return;
  }
  if (value === null || typeof value !== 'object' || value.constructor !== Object) return;
  for (const [key, inner] of Object.entries(value)) {
    if (BANNED_QUERY_OPERATORS.has(key)) throw new ScopeViolationError(`${key} is not allowed`);
    assertSafeFilter(inner);
  }
}

function touchesOwner(path: string): boolean {
  return path === 'userId' || path.startsWith('userId.');
}

function assertUpdateKeepsOwner(update: UpdateFilter<Document>): void {
  if (Array.isArray(update)) throw new ScopeViolationError('pipeline updates are not allowed');
  for (const [op, fields] of Object.entries(update)) {
    if (!op.startsWith('$')) throw new ScopeViolationError('replacement documents are not allowed');
    if (fields === null || typeof fields !== 'object') continue;
    for (const [path, target] of Object.entries(fields as Record<string, unknown>)) {
      if (
        touchesOwner(path) ||
        (op === '$rename' && typeof target === 'string' && touchesOwner(target))
      ) {
        throw new ScopeViolationError('userId cannot be changed');
      }
    }
  }
}

type Owned = { userId: ObjectId };
/** A new row: everything except the owner, which the scope fills in. */
export type NewRow<T extends Owned> = Omit<T, 'userId' | '_id'> & { _id?: ObjectId };

/**
 * One user's view of a collection. Every read, update and delete is limited to rows whose
 * `userId` matches, and inserts are stamped with it, so a route can never reach another
 * user's data by passing someone else's id.
 */
export class UserScopedCollection<T extends Owned & Document> {
  constructor(
    private readonly coll: Collection<T>,
    readonly userId: ObjectId,
  ) {}

  private scope(filter: Filter<T> = {}): Filter<T> {
    assertSafeFilter(filter);
    return { $and: [filter, { userId: this.userId }] } as Filter<T>;
  }

  findOne(filter: Filter<T> = {}, options?: FindOptions): Promise<WithId<T> | null> {
    return this.coll.findOne(this.scope(filter), options);
  }

  find(filter: Filter<T> = {}, options?: FindOptions) {
    return this.coll.find(this.scope(filter), options);
  }

  countDocuments(filter: Filter<T> = {}, options?: CountDocumentsOptions): Promise<number> {
    return this.coll.countDocuments(this.scope(filter), options);
  }

  insertOne(row: NewRow<T>, session?: ClientSession): Promise<InsertOneResult<T>> {
    return this.coll.insertOne(
      { ...row, userId: this.userId } as unknown as OptionalUnlessRequiredId<T>,
      session ? { session } : {},
    );
  }

  async insertMany(rows: NewRow<T>[], session?: ClientSession): Promise<ObjectId[]> {
    if (rows.length === 0) return [];
    const stamped = rows.map(
      (row) => ({ ...row, userId: this.userId }) as unknown as OptionalUnlessRequiredId<T>,
    );
    const result = await this.coll.insertMany(stamped, session ? { session } : {});
    return Object.values(result.insertedIds) as ObjectId[];
  }

  updateOne(
    filter: Filter<T>,
    update: UpdateFilter<T>,
    options?: UpdateOptions,
  ): Promise<UpdateResult<T>> {
    assertUpdateKeepsOwner(update as UpdateFilter<Document>);
    assertSafeFilter(update);
    return this.coll.updateOne(this.scope(filter), update, { ...options, upsert: false });
  }

  updateMany(
    filter: Filter<T>,
    update: UpdateFilter<T>,
    options?: UpdateOptions,
  ): Promise<UpdateResult<T>> {
    assertUpdateKeepsOwner(update as UpdateFilter<Document>);
    assertSafeFilter(update);
    return this.coll.updateMany(this.scope(filter), update, { ...options, upsert: false });
  }

  findOneAndUpdate(
    filter: Filter<T>,
    update: UpdateFilter<T>,
    session?: ClientSession,
  ): Promise<WithId<T> | null> {
    assertUpdateKeepsOwner(update as UpdateFilter<Document>);
    assertSafeFilter(update);
    return this.coll.findOneAndUpdate(this.scope(filter), update, {
      returnDocument: 'after',
      upsert: false,
      ...(session ? { session } : {}),
    });
  }

  deleteOne(filter: Filter<T>, session?: ClientSession): Promise<DeleteResult> {
    return this.coll.deleteOne(this.scope(filter), session ? { session } : {});
  }

  deleteMany(filter: Filter<T>, session?: ClientSession): Promise<DeleteResult> {
    return this.coll.deleteMany(this.scope(filter), session ? { session } : {});
  }

  /** Aggregation that always starts by matching this user's rows and never leaves the collection. */
  aggregate<R extends Document = Document>(pipeline: Document[], options?: AggregateOptions) {
    for (const stage of pipeline) {
      for (const name of Object.keys(stage)) {
        if (BANNED_STAGES.has(name)) throw new ScopeViolationError(`${name} is not allowed`);
      }
      assertSafeFilter(stage);
    }
    return this.coll.aggregate<R>([{ $match: { userId: this.userId } }, ...pipeline], options);
  }
}

/** The signed-in user's own record, addressed only by their id. */
export class SelfRecord {
  constructor(
    private readonly coll: Collection<UserDoc>,
    readonly userId: ObjectId,
  ) {}

  get(options?: FindOptions): Promise<WithId<UserDoc> | null> {
    return this.coll.findOne({ _id: this.userId }, options);
  }

  update(update: UpdateFilter<UserDoc>, session?: ClientSession): Promise<UpdateResult<UserDoc>> {
    if (Array.isArray(update)) throw new ScopeViolationError('pipeline updates are not allowed');
    assertSafeFilter(update);
    return this.coll.updateOne({ _id: this.userId }, update, session ? { session } : {});
  }
}

export type UserScope = { userId: ObjectId; self: SelfRecord } & {
  [N in UserOwnedName]: UserScopedCollection<CollectionTypes[N]>;
};

/**
 * The data-access layer for request handlers. Build it from the authenticated user's id
 * (never from request input) and use it for every read and write of user data.
 */
export function forUser(db: Db, userId: ObjectId): UserScope {
  const scoped = <N extends UserOwnedName>(name: N) =>
    new UserScopedCollection<CollectionTypes[N]>(collection(db, name), userId);
  return {
    userId,
    self: new SelfRecord(collection(db, 'users'), userId),
    authTokens: scoped('authTokens'),
    folders: scoped('folders'),
    documents: scoped('documents'),
    documentVersions: scoped('documentVersions'),
    documentChunks: scoped('documentChunks'),
    conversations: scoped('conversations'),
    messages: scoped('messages'),
    creditTransactions: scoped('creditTransactions'),
  };
}
