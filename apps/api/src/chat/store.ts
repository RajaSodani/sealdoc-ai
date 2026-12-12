import {
  decryptJson,
  decryptText,
  encryptJson,
  encryptText,
  type FieldContext,
} from '@sealdoc/crypto';
import type { ConversationDoc, MessageDoc, ObjectId, WithId } from '@sealdoc/db';
import type { Change } from './edits';

/** Chat text is encrypted with the user's fields key, bound to the row and field. */
export function messageField(id: ObjectId, field: string): FieldContext {
  return { collection: 'messages', id: id.toHexString(), field };
}
export function conversationField(id: ObjectId, field: string): FieldContext {
  return { collection: 'conversations', id: id.toHexString(), field };
}

export const sealText = (key: Buffer, id: ObjectId, field: string, text: string, kind: 'm' | 'c') =>
  encryptText(key, text, kind === 'm' ? messageField(id, field) : conversationField(id, field));

export function sealChanges(key: Buffer, messageId: ObjectId, changes: Change[]) {
  return encryptJson(key, changes, messageField(messageId, 'proposal.changesEnc'));
}

export function openChanges(key: Buffer, m: WithId<MessageDoc>): Change[] {
  if (!m.proposal) return [];
  return decryptJson<Change[]>(
    key,
    m.proposal.changesEnc,
    messageField(m._id, 'proposal.changesEnc'),
  );
}

/** The text a question quoted from a document, or null. */
export function openQuote(key: Buffer, m: WithId<MessageDoc>): string | null {
  return m.quote ? decryptText(key, m.quote.textEnc, messageField(m._id, 'quote.textEnc')) : null;
}

export function messageView(
  key: Buffer,
  m: WithId<MessageDoc>,
  currentVersions: Map<string, string | null>,
) {
  let proposal = null;
  if (m.proposal) {
    const current = currentVersions.get(m.proposal.targetDocumentId.toHexString());
    // A pending proposal whose document has since changed can no longer apply cleanly.
    const stale =
      m.proposal.status === 'pending' && current !== m.proposal.baseVersionId.toHexString();
    proposal = {
      targetDocumentId: m.proposal.targetDocumentId.toHexString(),
      baseVersionId: m.proposal.baseVersionId.toHexString(),
      status: stale ? 'stale' : m.proposal.status,
      changes: openChanges(key, m),
      resultVersionId: m.proposal.resultVersionId?.toHexString() ?? null,
      decidedAt: m.proposal.decidedAt,
    };
  }
  return {
    id: m._id.toHexString(),
    role: m.role,
    content: decryptText(key, m.contentEnc, messageField(m._id, 'contentEnc')),
    citations: m.citations.map((c) => ({
      documentId: c.documentId.toHexString(),
      versionId: c.versionId.toHexString(),
      chunkId: c.chunkId.toHexString(),
      page: c.page,
    })),
    mentionedDocumentIds: m.mentionedDocumentIds.map((id) => id.toHexString()),
    quote: m.quote
      ? { documentId: m.quote.documentId.toHexString(), text: openQuote(key, m) ?? '' }
      : null,
    proposal,
    model: m.model,
    regeneratedFromId: m.regeneratedFromId?.toHexString() ?? null,
    variant: m.variant,
    creditsCharged: m.creditsCharged,
    status: m.status,
    createdAt: m.createdAt,
  };
}

export function conversationView(key: Buffer, c: WithId<ConversationDoc>) {
  return {
    id: c._id.toHexString(),
    title: c.titleEnc ? decryptText(key, c.titleEnc, conversationField(c._id, 'titleEnc')) : null,
    scope: {
      kind: c.scope.kind,
      documentIds: c.scope.documentIds.map((id) => id.toHexString()),
      folderId: c.scope.folderId?.toHexString() ?? null,
      includeSubfolders: c.scope.includeSubfolders,
    },
    origin: c.origin,
    messageCount: c.messageCount,
    lastMessageAt: c.lastMessageAt,
    createdAt: c.createdAt,
  };
}
