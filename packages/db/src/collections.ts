import type { Db, Document, IndexDescription } from 'mongodb';
import { seedModels } from './models';
import type {
  AiModelDoc,
  AuditLogDoc,
  AuthTokenDoc,
  ConversationDoc,
  CreditTransactionDoc,
  DocumentChunkDoc,
  DocumentDoc,
  DocumentVersionDoc,
  FolderDoc,
  MessageDoc,
  UserDoc,
} from './types';

/** Collection names. documentFiles is a GridFS bucket (documentFiles.files and .chunks). */
export const COLLECTIONS = {
  users: 'users',
  authTokens: 'authTokens',
  folders: 'folders',
  documents: 'documents',
  documentVersions: 'documentVersions',
  documentChunks: 'documentChunks',
  conversations: 'conversations',
  messages: 'messages',
  creditTransactions: 'creditTransactions',
  aiModels: 'aiModels',
  auditLogs: 'auditLogs',
} as const;

export const DOCUMENT_FILES_BUCKET = 'documentFiles';

export interface CollectionTypes {
  users: UserDoc;
  authTokens: AuthTokenDoc;
  folders: FolderDoc;
  documents: DocumentDoc;
  documentVersions: DocumentVersionDoc;
  documentChunks: DocumentChunkDoc;
  conversations: ConversationDoc;
  messages: MessageDoc;
  creditTransactions: CreditTransactionDoc;
  aiModels: AiModelDoc;
  auditLogs: AuditLogDoc;
}

export type CollectionName = keyof CollectionTypes;

/** Collections whose every row belongs to one user and carries `userId`. */
export const USER_OWNED = [
  'authTokens',
  'folders',
  'documents',
  'documentVersions',
  'documentChunks',
  'conversations',
  'messages',
  'creditTransactions',
] as const satisfies readonly CollectionName[];

export type UserOwnedName = (typeof USER_OWNED)[number];

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

/** Every index the app relies on. `ensureIndexes` creates them; names are fixed so changes are reviewable. */
export const INDEXES: Record<CollectionName, IndexDescription[]> = {
  users: [{ key: { email: 1 }, name: 'email_unique', unique: true }],
  authTokens: [
    { key: { tokenHash: 1 }, name: 'tokenHash_unique', unique: true },
    { key: { userId: 1, type: 1 }, name: 'userId_type' },
    { key: { expiresAt: 1 }, name: 'expiresAt_ttl', expireAfterSeconds: 0 },
  ],
  folders: [
    {
      key: { userId: 1, parentId: 1, nameHmac: 1 },
      name: 'userId_parent_name_unique',
      unique: true,
    },
  ],
  documents: [
    { key: { userId: 1, deletedAt: 1, folderId: 1, updatedAt: -1 }, name: 'library' },
    { key: { userId: 1, labelIds: 1 }, name: 'userId_labels' },
    {
      key: { purgeAfter: 1 },
      name: 'purge_due',
      partialFilterExpression: { deletedAt: { $type: 'date' } },
    },
    {
      key: { createdAt: 1 },
      name: 'unfinished_uploads',
      partialFilterExpression: { status: 'uploading' },
    },
  ],
  documentVersions: [
    { key: { documentId: 1, versionNo: 1 }, name: 'document_versionNo_unique', unique: true },
    { key: { userId: 1 }, name: 'userId' },
  ],
  documentChunks: [
    { key: { documentId: 1, versionId: 1, ordinal: 1 }, name: 'retrieval' },
    { key: { userId: 1, blindIndex: 1 }, name: 'userId_blindIndex' },
  ],
  conversations: [
    { key: { userId: 1, lastMessageAt: -1 }, name: 'chat_list' },
    { key: { userId: 1, 'scope.documentIds': 1 }, name: 'userId_scopeDocuments' },
  ],
  messages: [
    { key: { conversationId: 1, createdAt: 1 }, name: 'history' },
    { key: { userId: 1 }, name: 'userId' },
  ],
  creditTransactions: [
    { key: { userId: 1, createdAt: -1 }, name: 'statement' },
    { key: { idempotencyKey: 1 }, name: 'idempotencyKey_unique', unique: true },
  ],
  aiModels: [{ key: { enabled: 1 }, name: 'enabled' }],
  auditLogs: [
    { key: { actorId: 1, createdAt: -1 }, name: 'actor_recent' },
    { key: { createdAt: 1 }, name: 'createdAt_ttl', expireAfterSeconds: ONE_YEAR_SECONDS },
  ],
};

/** GridFS indexes beyond the driver's own: owner lookup and unfinished-upload cleanup. */
const FILE_INDEXES: IndexDescription[] = [
  { key: { 'metadata.userId': 1 }, name: 'metadata_userId' },
  { key: { 'metadata.complete': 1, uploadDate: 1 }, name: 'unfinished' },
];

/** Encrypted segments are written straight into chunks, so this index is ours to create. */
const CHUNK_INDEXES: IndexDescription[] = [
  { key: { files_id: 1, n: 1 }, name: 'files_id_1_n_1', unique: true },
];

/**
 * Server-side rule on every user-owned collection: a row without an ObjectId `userId`
 * is rejected by MongoDB itself, even if application code has a bug.
 */
const USER_ID_VALIDATOR: Document = {
  $jsonSchema: {
    bsonType: 'object',
    required: ['userId'],
    properties: { userId: { bsonType: 'objectId' } },
  },
};

export function collection<N extends CollectionName>(db: Db, name: N) {
  return db.collection<CollectionTypes[N]>(COLLECTIONS[name]);
}

/** Creates collections, validators and indexes. Safe to run on every start. */
export async function ensureIndexes(db: Db): Promise<void> {
  const existing = new Set(
    (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name),
  );
  const owned = new Set<string>(USER_OWNED);

  for (const name of Object.keys(INDEXES) as CollectionName[]) {
    const validator = owned.has(name) ? USER_ID_VALIDATOR : undefined;
    if (!existing.has(COLLECTIONS[name])) {
      await db.createCollection(
        COLLECTIONS[name],
        validator ? { validator, validationLevel: 'strict' } : {},
      );
    } else if (validator) {
      await db.command({ collMod: COLLECTIONS[name], validator, validationLevel: 'strict' });
    }
    const indexes = INDEXES[name];
    if (indexes.length > 0) await db.collection(COLLECTIONS[name]).createIndexes(indexes);
  }
  await db.collection(`${DOCUMENT_FILES_BUCKET}.files`).createIndexes(FILE_INDEXES);
  await db.collection(`${DOCUMENT_FILES_BUCKET}.chunks`).createIndexes(CHUNK_INDEXES);
  await seedModels(db);
}
