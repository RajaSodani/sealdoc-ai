import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { describe, expect, it } from 'vitest';
import {
  DecryptionError,
  EXAMPLE_MASTER_KEY,
  EnvKeyProvider,
  KeyCache,
  RECORD_OVERHEAD,
  SecretManagerKeyProvider,
  blindIndexTokens,
  contentHmac,
  createDecryptStream,
  createDocumentKey,
  createEncryptStream,
  createUserKey,
  decryptContent,
  decryptJson,
  decryptText,
  deriveKey,
  encryptContent,
  encryptJson,
  encryptText,
  encryptedSize,
  keyProviderFromEnv,
  nameHmac,
  newKey,
  openDocumentKey,
  openUserKey,
  queryTokens,
  type SegmentContext,
} from './index';

const provider = new EnvKeyProvider(EXAMPLE_MASTER_KEY);
const SEG = 1024; // small segments keep tests fast; production uses 1 MB

function bytes(n: number): Buffer {
  return Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + 7) % 256));
}

describe('master and user keys', () => {
  it('the example master key is 32 bytes', () => {
    expect(Buffer.from(EXAMPLE_MASTER_KEY, 'base64')).toHaveLength(32);
  });

  it('wraps and unwraps a user key', async () => {
    const { key, stored } = await createUserKey(provider, 'user-1');
    expect(stored.wrappedUserKey).toHaveLength(61);
    expect(stored.wrappedUserKey.includes(key)).toBe(false);
    expect(await openUserKey(provider, 'user-1', stored)).toEqual(key);
  });

  it("refuses a wrapped key copied onto another user's record", async () => {
    const { stored } = await createUserKey(provider, 'user-1');
    await expect(openUserKey(provider, 'user-2', stored)).rejects.toThrow(DecryptionError);
  });

  it('refuses the wrong master key', async () => {
    const { stored } = await createUserKey(provider, 'user-1');
    const other = new EnvKeyProvider(newKey().toString('base64'));
    await expect(openUserKey(other, 'user-1', stored)).rejects.toThrow(DecryptionError);
  });

  it('rejects malformed master keys', () => {
    expect(() => new EnvKeyProvider('c2hvcnQ=')).toThrow(/32 bytes/);
    expect(() => keyProviderFromEnv({ KEY_PROVIDER: 'env' })).toThrow(/MASTER_KEY/);
  });

  it('document keys are bound to their document', () => {
    const userKey = newKey();
    const { dek, wrappedDek } = createDocumentKey(userKey, 'doc-1');
    expect(openDocumentKey(userKey, 'doc-1', wrappedDek)).toEqual(dek);
    expect(() => openDocumentKey(userKey, 'doc-2', wrappedDek)).toThrow(DecryptionError);
    expect(() => openDocumentKey(newKey(), 'doc-1', wrappedDek)).toThrow(DecryptionError);
  });

  it('derives different keys per purpose', () => {
    const userKey = newKey();
    expect(deriveKey(userKey, 'fields')).not.toEqual(deriveKey(userKey, 'blind-index'));
    expect(deriveKey(userKey, 'fields')).toEqual(deriveKey(userKey, 'fields'));
  });
});

describe('Secret Manager provider', () => {
  it('reads the key once and names it by the resolved version', async () => {
    let calls = 0;
    const client = {
      accessSecretVersion: ({ name }: { name: string }) => {
        calls += 1;
        const resolved = name.replace('latest', '3');
        return Promise.resolve([
          { name: resolved, payload: { data: Buffer.from(EXAMPLE_MASTER_KEY) } },
        ] as [{ name: string; payload: { data: Buffer } }]);
      },
    };
    const gsm = new SecretManagerKeyProvider('projects/p/secrets/master/versions/latest', client);
    const { kekId, key } = await gsm.current();
    expect(kekId).toBe('gsm:projects/p/secrets/master/versions/3');
    expect(key).toHaveLength(32);
    await gsm.current();
    await gsm.get(kekId);
    expect(calls).toBe(1);

    const { stored } = await createUserKey(gsm, 'u');
    expect(stored.kekId).toBe(kekId);
    await expect(openUserKey(gsm, 'u', stored)).resolves.toHaveLength(32);
  });
});

describe('encrypted fields', () => {
  const key = newKey();
  const ctx = { collection: 'documents', id: 'doc-1', field: 'titleEnc' };

  it('round-trips text and JSON', () => {
    expect(decryptText(key, encryptText(key, 'Biopsy results 2026', ctx), ctx)).toBe(
      'Biopsy results 2026',
    );
    const changes = [{ before: 'a', after: 'b' }];
    expect(decryptJson(key, encryptJson(key, changes, ctx), ctx)).toEqual(changes);
  });

  it('never contains the plaintext and differs each time', () => {
    const a = encryptText(key, 'Biopsy results', ctx);
    const b = encryptText(key, 'Biopsy results', ctx);
    expect(a.ct.toString('utf8')).not.toContain('Biopsy');
    expect(a.iv.equals(b.iv)).toBe(false);
  });

  it('refuses a value moved to another record or field', () => {
    const value = encryptText(key, 'secret', ctx);
    expect(() => decryptText(key, value, { ...ctx, id: 'doc-2' })).toThrow(DecryptionError);
    expect(() => decryptText(key, value, { ...ctx, field: 'fileNameEnc' })).toThrow(
      DecryptionError,
    );
  });

  it('refuses a tampered value', () => {
    const value = encryptText(key, 'secret', ctx);
    value.ct[0] = (value.ct[0] ?? 0) ^ 1;
    expect(() => decryptText(key, value, ctx)).toThrow(DecryptionError);
  });

  it('reads values shaped like BSON Binary', () => {
    const value = encryptText(key, 'from mongo', ctx);
    const asBinary = (b: Buffer) => ({ buffer: new Uint8Array(b), length: () => b.length });
    const stored = {
      ...value,
      iv: asBinary(value.iv),
      ct: asBinary(value.ct),
      tag: asBinary(value.tag),
    };
    expect(decryptText(key, stored, ctx)).toBe('from mongo');
  });
});

describe('segment encryption', () => {
  const dek = newKey();

  it.each([0, 1, SEG - 1, SEG, SEG + 1, SEG * 3, SEG * 3 + 17])('round-trips %i bytes', (size) => {
    const plain = bytes(size);
    const stored = encryptContent(dek, 'doc-1', plain, SEG);
    const ctx: SegmentContext = { objectId: 'doc-1', plaintextSize: size, segmentBytes: SEG };
    expect(stored).toHaveLength(encryptedSize(ctx));
    expect(decryptContent(dek, ctx, stored)).toEqual(plain);
  });

  it('streams in and out with odd chunk sizes', async () => {
    const plain = bytes(SEG * 5 + 300);
    const ctx: SegmentContext = {
      objectId: 'doc-1',
      plaintextSize: plain.length,
      segmentBytes: SEG,
    };
    const pieces = (b: Buffer, n: number) =>
      Readable.from(
        Array.from({ length: Math.ceil(b.length / n) }, (_, i) => b.subarray(i * n, i * n + n)),
      );
    const enc = createEncryptStream(dek, ctx);
    const encrypted = buffer(enc);
    await pipeline(pieces(plain, 777), enc);
    const stored = await encrypted;
    const dec = createDecryptStream(dek, ctx);
    const decrypted = buffer(dec);
    await pipeline(pieces(stored, 500), dec);
    expect(await decrypted).toEqual(plain);
  });

  const plain = bytes(SEG * 3);
  const ctx: SegmentContext = { objectId: 'doc-1', plaintextSize: plain.length, segmentBytes: SEG };
  const record = SEG + RECORD_OVERHEAD;
  const stored = encryptContent(dek, 'doc-1', plain, SEG);

  it('rejects a flipped bit', () => {
    const bad = Buffer.from(stored);
    bad[record + 40] = (bad[record + 40] ?? 0) ^ 0x01;
    expect(() => decryptContent(dek, ctx, bad)).toThrow(DecryptionError);
  });

  it('rejects reordered segments', () => {
    const swapped = Buffer.concat([
      stored.subarray(record, 2 * record),
      stored.subarray(0, record),
      stored.subarray(2 * record),
    ]);
    expect(() => decryptContent(dek, ctx, swapped)).toThrow(DecryptionError);
  });

  it('rejects truncation, even when the declared size is changed to match', () => {
    const truncated = stored.subarray(0, 2 * record);
    expect(() => decryptContent(dek, ctx, truncated)).toThrow(DecryptionError);
    expect(() => decryptContent(dek, { ...ctx, plaintextSize: SEG * 2 }, truncated)).toThrow(
      DecryptionError,
    );
  });

  it('rejects truncation in streaming mode', async () => {
    const dec = createDecryptStream(dek, ctx);
    await expect(pipeline(Readable.from([stored.subarray(0, 2 * record)]), dec)).rejects.toThrow(
      DecryptionError,
    );
  });

  it('rejects segments moved from another document', () => {
    const other = encryptContent(dek, 'doc-2', plain, SEG);
    expect(() => decryptContent(dek, ctx, other)).toThrow(DecryptionError);
  });

  it('refuses input longer or shorter than declared', async () => {
    const short = createEncryptStream(dek, { ...ctx, plaintextSize: plain.length + 1 });
    await expect(pipeline(Readable.from([plain]), short)).rejects.toThrow(/less data/);
    const long = createEncryptStream(dek, { ...ctx, plaintextSize: plain.length - 1 });
    await expect(pipeline(Readable.from([plain]), long)).rejects.toThrow(/more data/);
  });

  it('stores no readable text', () => {
    const text = Buffer.from('Patient: Jane Example. Diagnosis: confidential. '.repeat(100));
    const enc = encryptContent(dek, 'doc-1', text, SEG);
    expect(enc.toString('latin1')).not.toContain('Patient');
    expect(enc.toString('latin1')).not.toContain('confidential');
  });
});

describe('blind index', () => {
  const k1 = deriveKey(newKey(), 'blind-index');
  const k2 = deriveKey(newKey(), 'blind-index');

  it('is deterministic per user, case and width insensitive', () => {
    const tokens = blindIndexTokens(k1, 'Invoice ＩＮＶＯＩＣＥ invoice, Müller 2026');
    expect(tokens).toHaveLength(3);
    expect(queryTokens(k1, 'MÜLLER').every((t) => tokens.includes(t))).toBe(true);
  });

  it('gives different tokens for different users', () => {
    expect(blindIndexTokens(k1, 'invoice')).not.toEqual(blindIndexTokens(k2, 'invoice'));
  });

  it('separates name and content HMACs from word tokens', () => {
    expect(nameHmac(k1, ' Taxes ')).toBe(nameHmac(k1, 'taxes'));
    expect(nameHmac(k1, 'taxes')).not.toBe(blindIndexTokens(k1, 'taxes')[0]);
    expect(contentHmac(k1, 'AB')).toBe(contentHmac(k1, 'ab'));
  });
});

describe('key cache', () => {
  it('loads once within the TTL and wipes keys it evicts', async () => {
    const cache = new KeyCache(60_000, 1);
    let loads = 0;
    const load = () => {
      loads += 1;
      return Promise.resolve(newKey());
    };
    const a = await cache.get('a', load);
    await cache.get('a', load);
    expect(loads).toBe(1);
    await cache.get('b', load);
    expect(a.equals(Buffer.alloc(32))).toBe(true);
  });
});
