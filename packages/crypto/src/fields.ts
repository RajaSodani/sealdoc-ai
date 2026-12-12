import { aad, open, seal } from './aead';
import { DecryptionError, toBuffer, type BytesLike } from './bytes';

/** Stored shape of an encrypted field (`*Enc` in the schema). */
export interface EncryptedValue {
  v: 1;
  keyVersion: number;
  iv: Buffer;
  ct: Buffer;
  tag: Buffer;
}

/** What comes back from MongoDB, where the byte fields are BSON Binary. */
export interface StoredEncryptedValue {
  v: number;
  keyVersion: number;
  iv: BytesLike;
  ct: BytesLike;
  tag: BytesLike;
}

/**
 * Where a value lives: collection, record id and field name. Bound into the ciphertext, so a
 * value copied into another record or field fails to decrypt.
 */
export interface FieldContext {
  collection: string;
  id: string;
  field: string;
}

function fieldAad(ctx: FieldContext): Buffer {
  return aad('sealdoc/field/v1', ctx.collection, ctx.id, ctx.field);
}

export function encryptBytes(
  key: Buffer,
  plaintext: Buffer,
  ctx: FieldContext,
  keyVersion = 1,
): EncryptedValue {
  const { iv, ct, tag } = seal(key, plaintext, fieldAad(ctx));
  return { v: 1, keyVersion, iv, ct, tag };
}

export function decryptBytes(key: Buffer, value: StoredEncryptedValue, ctx: FieldContext): Buffer {
  if (value.v !== 1) throw new DecryptionError(`unsupported version ${value.v}`);
  return open(
    key,
    { iv: toBuffer(value.iv), ct: toBuffer(value.ct), tag: toBuffer(value.tag) },
    fieldAad(ctx),
  );
}

export function encryptText(
  key: Buffer,
  text: string,
  ctx: FieldContext,
  keyVersion = 1,
): EncryptedValue {
  return encryptBytes(key, Buffer.from(text, 'utf8'), ctx, keyVersion);
}

export function decryptText(key: Buffer, value: StoredEncryptedValue, ctx: FieldContext): string {
  return decryptBytes(key, value, ctx).toString('utf8');
}

export function encryptJson(
  key: Buffer,
  data: unknown,
  ctx: FieldContext,
  keyVersion = 1,
): EncryptedValue {
  return encryptText(key, JSON.stringify(data), ctx, keyVersion);
}

export function decryptJson<T>(key: Buffer, value: StoredEncryptedValue, ctx: FieldContext): T {
  return JSON.parse(decryptText(key, value, ctx)) as T;
}
