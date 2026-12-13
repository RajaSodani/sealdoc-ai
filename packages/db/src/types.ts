import type { Binary, ObjectId } from 'mongodb';

/** Bytes as written (Buffer) or as read back (BSON Binary). */
export type Bytes = Binary | Uint8Array;

/**
 * An encrypted value as stored in MongoDB. Fields whose names end in `Enc` hold one of these.
 * Produced and read by the crypto package (part 3); the database never sees plaintext.
 */
export interface EncryptedField {
  /** Format version of this envelope. */
  v: 1;
  /** Version of the key that encrypted it, so keys can rotate. */
  keyVersion: number;
  /** 12-byte AES-GCM nonce. */
  iv: Bytes;
  ct: Bytes;
  /** 16-byte AES-GCM authentication tag. */
  tag: Bytes;
}

export type DocumentFormat = 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'txt' | 'md' | 'csv';
export type AiProvider = 'openai' | 'anthropic' | 'gemini';

export interface Label {
  _id: ObjectId;
  nameEnc: EncryptedField;
  /** HMAC of the normalised name, for uniqueness without decrypting. */
  nameHmac: string;
  color: string;
}

export interface UserDoc {
  _id: ObjectId;
  /** Lowercased; unique. */
  email: string;
  /** argon2id. */
  passwordHash: string;
  /** Phase 2. */
  emailVerifiedAt: Date | null;
  role: 'user' | 'admin';
  status: 'active' | 'suspended';
  /** Cached balance; creditTransactions is the source of truth. */
  credits: { balance: number; reserved: number };
  keys: { wrappedUserKey: Bytes; kekId: string; keyVersion: number };
  labels: Label[];
  security: {
    failedLogins: number;
    lockedUntil: Date | null;
    /** Phase 2. */
    mfa: { enabled: boolean };
  };
  preferences: { defaultModel: string };
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthTokenDoc {
  _id: ObjectId;
  userId: ObjectId;
  type: 'refresh' | 'password_reset';
  /** SHA-256 of the token; the token itself is never stored. */
  tokenHash: string;
  /** Refresh rotation family, for reuse detection. */
  family: string | null;
  userAgent: string | null;
  ipHash: string | null;
  createdAt: Date;
  /** TTL index removes the row at this time. */
  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;
}

export interface FolderDoc {
  _id: ObjectId;
  userId: ObjectId;
  parentId: ObjectId | null;
  nameEnc: EncryptedField;
  /** Unique per parent folder. */
  nameHmac: string;
  createdAt: Date;
}

export type DocumentStatus = 'uploading' | 'queued' | 'processing' | 'ready' | 'failed';

export interface DocumentDoc {
  _id: ObjectId;
  userId: ObjectId;
  folderId: ObjectId | null;
  labelIds: ObjectId[];
  titleEnc: EncryptedField;
  fileNameEnc: EncryptedField;
  mimeType: string;
  format: DocumentFormat;
  /** At most MAX_UPLOAD_BYTES. */
  sizeBytes: number;
  /** HMAC of the plaintext, for duplicate detection per user. */
  contentHmac: string | null;
  pageCount: number | null;
  status: DocumentStatus;
  processing: {
    stage: 'extract' | 'ocr' | 'chunk' | 'embed' | null;
    progress: number;
    ocrPages: number;
    error: string | null;
    attempts: number;
  };
  encryption: {
    wrappedDek: Bytes;
    alg: 'AES-256-GCM';
    segmentBytes: number;
    keyVersion: number;
  };
  storage: { provider: 'gridfs'; fileId: ObjectId | null };
  currentVersionId: ObjectId | null;
  /**
   * Set on a newer file uploaded for an existing document: this row is hidden from the
   * library, and once read it becomes that document's next version and is removed.
   */
  replaces?: ObjectId | null;
  /** The version a replacement became, so a retried job does not add it twice. */
  mergedVersionId?: ObjectId | null;
  deletedAt: Date | null;
  purgeAfter: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DocumentVersionDoc {
  _id: ObjectId;
  documentId: ObjectId;
  userId: ObjectId;
  /** Unique per document. */
  versionNo: number;
  /** Small text inline; above 8 MB it lives in GridFS instead. */
  contentEnc: EncryptedField | null;
  contentFileId: ObjectId | null;
  sizeBytes: number;
  /**
   * manual: restored from an older version. edit: changed by hand in the editor.
   * upload: read from a newer file the user uploaded for this document.
   */
  source: 'extraction' | 'proposal' | 'manual' | 'edit' | 'upload';
  fromMessageId: ObjectId | null;
  createdAt: Date;
}

export interface DocumentChunkDoc {
  _id: ObjectId;
  documentId: ObjectId;
  userId: ObjectId;
  versionId: ObjectId;
  ordinal: number;
  pageStart: number | null;
  pageEnd: number | null;
  sectionPathEnc: EncryptedField | null;
  textEnc: EncryptedField;
  tokenCount: number;
  /** Decrypted only in memory to compute similarity. */
  embeddingEnc: EncryptedField | null;
  embeddingModel: string | null;
  /** HMACs of normalised words, for exact keyword lookup. */
  blindIndex: string[];
  createdAt: Date;
}

export interface ConversationDoc {
  _id: ObjectId;
  userId: ObjectId;
  scope: {
    kind: 'documents' | 'folder';
    /** At most CHAT_SCOPE_MAX_DOCUMENTS. */
    documentIds: ObjectId[];
    folderId: ObjectId | null;
    includeSubfolders: boolean;
  };
  origin: 'chat_page' | 'document_panel';
  titleEnc: EncryptedField | null;
  summaryEnc: EncryptedField | null;
  summaryThroughMessageId: ObjectId | null;
  messageCount: number;
  lastMessageAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
}

export interface Citation {
  documentId: ObjectId;
  versionId: ObjectId;
  chunkId: ObjectId;
  page: number | null;
}

export interface EditProposal {
  targetDocumentId: ObjectId;
  baseVersionId: ObjectId;
  /** Encrypted list of { before, after } changes. */
  changesEnc: EncryptedField;
  status: 'pending' | 'accepted' | 'rejected' | 'stale';
  resultVersionId: ObjectId | null;
  decidedAt: Date | null;
}

export interface MessageDoc {
  _id: ObjectId;
  conversationId: ObjectId;
  userId: ObjectId;
  role: 'user' | 'assistant';
  contentEnc: EncryptedField;
  mentionedDocumentIds: ObjectId[];
  /**
   * Questions only: text the user selected in a document to ask about it, encrypted with
   * the user's fields key like the message. Missing on messages stored before quotes.
   */
  quote?: { documentId: ObjectId; textEnc: EncryptedField } | null;
  citations: Citation[];
  proposal: EditProposal | null;
  provider: AiProvider | null;
  model: string | null;
  regeneratedFromId: ObjectId | null;
  variant: number;
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number } | null;
  creditsCharged: number;
  status: 'streaming' | 'complete' | 'failed';
  createdAt: Date;
}

export interface CreditTransactionDoc {
  _id: ObjectId;
  userId: ObjectId;
  type: 'signup_grant' | 'admin_topup' | 'usage' | 'refund' | 'adjustment';
  /** Positive adds credits, negative spends them. */
  amount: number;
  balanceAfter: number;
  ref: { kind: 'message' | 'ingest' | 'admin'; id: ObjectId | null } | null;
  model: string | null;
  tokens: { input: number; output: number } | null;
  multiplier: number | null;
  /** The admin, for top-ups. */
  actorId: ObjectId | null;
  note: string | null;
  /** Unique: the same charge can never be recorded twice. */
  idempotencyKey: string;
  createdAt: Date;
}

export interface AiModelDoc {
  /** The provider's model id, e.g. 'gpt-6-luna'. */
  _id: string;
  provider: AiProvider;
  displayName: string;
  multiplier: number;
  creditsPer1kInput: number;
  creditsPer1kOutput: number;
  /**
   * What the provider charges, in US dollars per million tokens, so the admin console can
   * show what a credit costs. Entered by an admin from the provider's price list; null
   * (or missing, on models stored before this field) until then.
   */
  costPer1mInputUsd?: number | null;
  costPer1mOutputUsd?: number | null;
  contextWindow: number;
  supportsVision: boolean;
  isDefault: boolean;
  enabled: boolean;
}

export interface AuditLogDoc {
  _id: ObjectId;
  actorId: ObjectId | null;
  actorRole: 'user' | 'admin' | 'system';
  /** e.g. 'auth.login', 'admin.credit_topup'. */
  action: string;
  targetType: string | null;
  targetId: string | null;
  ipHash: string | null;
  userAgent: string | null;
  /** Never document content. */
  meta: Record<string, unknown>;
  createdAt: Date;
}
