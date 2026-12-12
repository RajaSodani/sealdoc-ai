import { hkdfSync } from 'node:crypto';
import { aad, newKey, open, seal, IV_BYTES, KEY_BYTES, TAG_BYTES } from './aead';
import { DecryptionError, toBuffer, wipe, type BytesLike } from './bytes';
import type { KeyProvider } from './providers';

/*
 * Key hierarchy
 *   master key (KeyProvider: env or Secret Manager)
 *     └─ user key, one per user, stored wrapped on the user record
 *          ├─ document key (DEK), one per document, stored wrapped on the document
 *          └─ derived keys: field encryption, blind index / name HMACs
 */

const WRAP_VERSION = 1;
const WRAPPED_BYTES = 1 + IV_BYTES + TAG_BYTES + KEY_BYTES;

/** Wrapped key layout: version (1) | iv (12) | tag (16) | ciphertext (32). */
function pack(version: number, iv: Buffer, tag: Buffer, ct: Buffer): Buffer {
  return Buffer.concat([Buffer.from([version]), iv, tag, ct]);
}

function unpack(wrapped: Buffer) {
  if (wrapped.length !== WRAPPED_BYTES || wrapped[0] !== WRAP_VERSION)
    throw new DecryptionError('malformed key');
  return {
    iv: wrapped.subarray(1, 1 + IV_BYTES),
    tag: wrapped.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES),
    ct: wrapped.subarray(1 + IV_BYTES + TAG_BYTES),
  };
}

/** Encrypts a key under a wrapping key; `context` stops a wrapped key being moved to another record. */
export function wrapKey(wrappingKey: Buffer, key: Buffer, context: string): Buffer {
  const { iv, ct, tag } = seal(wrappingKey, key, aad('sealdoc/wrap/v1', context));
  return pack(WRAP_VERSION, iv, tag, ct);
}

export function unwrapKey(wrappingKey: Buffer, wrapped: BytesLike, context: string): Buffer {
  return open(wrappingKey, unpack(toBuffer(wrapped)), aad('sealdoc/wrap/v1', context));
}

export interface WrappedUserKey {
  wrappedUserKey: Buffer;
  kekId: string;
  keyVersion: number;
}

/** A fresh user key, returned in the clear (for immediate use) and wrapped by the master key. */
export async function createUserKey(
  provider: KeyProvider,
  userId: string,
): Promise<{ key: Buffer; stored: WrappedUserKey }> {
  const key = newKey();
  const { kekId, key: master } = await provider.current();
  return {
    key,
    stored: { wrappedUserKey: wrapKey(master, key, `user:${userId}`), kekId, keyVersion: 1 },
  };
}

export async function openUserKey(
  provider: KeyProvider,
  userId: string,
  stored: { wrappedUserKey: BytesLike; kekId: string },
): Promise<Buffer> {
  const master = await provider.get(stored.kekId);
  return unwrapKey(master, stored.wrappedUserKey, `user:${userId}`);
}

/** A fresh document key wrapped by the owner's user key. */
export function createDocumentKey(
  userKey: Buffer,
  documentId: string,
): { dek: Buffer; wrappedDek: Buffer } {
  const dek = newKey();
  return { dek, wrappedDek: wrapKey(userKey, dek, `document:${documentId}`) };
}

export function openDocumentKey(
  userKey: Buffer,
  documentId: string,
  wrappedDek: BytesLike,
): Buffer {
  return unwrapKey(userKey, wrappedDek, `document:${documentId}`);
}

/** Purpose-specific keys derived from a user key, so one key is never used for two jobs. */
export type DerivedPurpose = 'fields' | 'blind-index';

export function deriveKey(userKey: Buffer, purpose: DerivedPurpose): Buffer {
  return Buffer.from(
    hkdfSync('sha256', userKey, Buffer.alloc(0), `sealdoc/${purpose}/v1`, KEY_BYTES),
  );
}

/**
 * Short-lived in-memory cache of unwrapped keys, so a request does not hit Secret Manager
 * and unwrap for every field. Entries are wiped on expiry; nothing is written anywhere.
 */
export class KeyCache {
  private readonly entries = new Map<string, { key: Buffer; expires: number }>();

  constructor(
    private readonly ttlMs = 5 * 60 * 1000,
    private readonly maxEntries = 1000,
  ) {}

  async get(id: string, load: () => Promise<Buffer>): Promise<Buffer> {
    const now = Date.now();
    const hit = this.entries.get(id);
    if (hit && hit.expires > now) return hit.key;
    if (hit) this.delete(id);
    const key = await load();
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.delete(oldest);
    }
    this.entries.set(id, { key, expires: now + this.ttlMs });
    return key;
  }

  delete(id: string): void {
    const hit = this.entries.get(id);
    if (hit) wipe(hit.key);
    this.entries.delete(id);
  }

  clear(): void {
    for (const id of [...this.entries.keys()]) this.delete(id);
  }
}
