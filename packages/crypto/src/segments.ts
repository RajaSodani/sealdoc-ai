import { Transform, type TransformCallback } from 'node:stream';
import { ENCRYPTION_SEGMENT_BYTES } from '@sealdoc/shared';
import { aad, open, seal, IV_BYTES, TAG_BYTES } from './aead';
import { DecryptionError } from './bytes';

/*
 * Large content (original files, big versions) is encrypted in 1 MB segments.
 * Each stored record is iv (12) | ciphertext | tag (16). The AAD of every segment binds:
 *   - the document id       → a segment cannot move to another document
 *   - its index             → segments cannot be swapped or reordered
 *   - the plaintext size    → the segment count is fixed, so truncation or extension fails
 * The size is known up front (uploads declare it), which avoids a separate "final" flag.
 */

export const RECORD_OVERHEAD = IV_BYTES + TAG_BYTES;

export interface SegmentContext {
  /** The document (or version) the content belongs to. */
  objectId: string;
  /** Exact plaintext length in bytes. */
  plaintextSize: number;
  segmentBytes?: number;
}

function segBytes(ctx: SegmentContext): number {
  return ctx.segmentBytes ?? ENCRYPTION_SEGMENT_BYTES;
}

export function segmentCount(ctx: SegmentContext): number {
  return Math.max(1, Math.ceil(ctx.plaintextSize / segBytes(ctx)));
}

/** Plaintext length of segment `index`. */
export function segmentPlainLength(ctx: SegmentContext, index: number): number {
  const count = segmentCount(ctx);
  if (index < 0 || index >= count) throw new RangeError(`segment ${index} outside 0..${count - 1}`);
  if (index < count - 1) return segBytes(ctx);
  return ctx.plaintextSize - segBytes(ctx) * (count - 1);
}

/** Total stored (encrypted) length for content of this size. */
export function encryptedSize(ctx: SegmentContext): number {
  return ctx.plaintextSize + segmentCount(ctx) * RECORD_OVERHEAD;
}

function segmentAad(ctx: SegmentContext, index: number): Buffer {
  const meta = Buffer.alloc(16);
  meta.writeUInt32BE(index, 0);
  meta.writeBigUInt64BE(BigInt(ctx.plaintextSize), 4);
  meta.writeUInt32BE(segBytes(ctx), 12);
  return aad('sealdoc/segment/v1', ctx.objectId, meta);
}

export function encryptSegment(
  key: Buffer,
  ctx: SegmentContext,
  index: number,
  plaintext: Buffer,
): Buffer {
  if (plaintext.length !== segmentPlainLength(ctx, index)) {
    throw new RangeError(`segment ${index} must be ${segmentPlainLength(ctx, index)} bytes`);
  }
  const { iv, ct, tag } = seal(key, plaintext, segmentAad(ctx, index));
  return Buffer.concat([iv, ct, tag]);
}

export function decryptSegment(
  key: Buffer,
  ctx: SegmentContext,
  index: number,
  record: Buffer,
): Buffer {
  const expected = segmentPlainLength(ctx, index) + RECORD_OVERHEAD;
  if (record.length !== expected)
    throw new DecryptionError(`segment ${index} has the wrong length`);
  return open(
    key,
    {
      iv: record.subarray(0, IV_BYTES),
      ct: record.subarray(IV_BYTES, record.length - TAG_BYTES),
      tag: record.subarray(record.length - TAG_BYTES),
    },
    segmentAad(ctx, index),
  );
}

/** Splits a byte stream into fixed-size pieces, calling `onPiece` for each full one. */
class Splitter {
  private parts: Buffer[] = [];
  private size = 0;

  constructor(private readonly pieceSize: () => number) {}

  push(chunk: Buffer, onPiece: (piece: Buffer) => void): void {
    this.parts.push(chunk);
    this.size += chunk.length;
    let want = this.pieceSize();
    while (want > 0 && this.size >= want) {
      const all = Buffer.concat(this.parts);
      onPiece(all.subarray(0, want));
      const rest = all.subarray(want);
      this.parts = rest.length ? [rest] : [];
      this.size = rest.length;
      want = this.pieceSize();
    }
  }

  get pending(): number {
    return this.size;
  }

  take(): Buffer {
    const all = Buffer.concat(this.parts);
    this.parts = [];
    this.size = 0;
    return all;
  }
}

/** Encrypts a plaintext stream of exactly `ctx.plaintextSize` bytes into segment records. */
export function createEncryptStream(key: Buffer, ctx: SegmentContext): Transform {
  const count = segmentCount(ctx);
  let index = 0;
  const splitter = new Splitter(() => (index < count ? segmentPlainLength(ctx, index) : 0));
  return new Transform({
    transform(chunk: Buffer, _enc, cb: TransformCallback) {
      try {
        splitter.push(chunk, (piece) => {
          this.push(encryptSegment(key, ctx, index, piece));
          index += 1;
        });
        if (index >= count && splitter.pending > 0)
          throw new RangeError('more data than the declared size');
        cb();
      } catch (err) {
        cb(err as Error);
      }
    },
    flush(cb) {
      try {
        // An empty input still produces one (empty) segment.
        if (index === count - 1 && splitter.pending === 0 && segmentPlainLength(ctx, index) === 0) {
          this.push(encryptSegment(key, ctx, index, Buffer.alloc(0)));
          index += 1;
        }
        if (index !== count || splitter.pending > 0)
          throw new RangeError('less data than the declared size');
        cb();
      } catch (err) {
        cb(err as Error);
      }
    },
  });
}

/** Decrypts a stream of segment records; fails on any tampering, reordering or truncation. */
export function createDecryptStream(key: Buffer, ctx: SegmentContext): Transform {
  const count = segmentCount(ctx);
  let index = 0;
  const splitter = new Splitter(() =>
    index < count ? segmentPlainLength(ctx, index) + RECORD_OVERHEAD : 0,
  );
  return new Transform({
    transform(chunk: Buffer, _enc, cb: TransformCallback) {
      try {
        splitter.push(chunk, (record) => {
          this.push(decryptSegment(key, ctx, index, record));
          index += 1;
        });
        if (index >= count && splitter.pending > 0) throw new DecryptionError('trailing data');
        cb();
      } catch (err) {
        cb(err as Error);
      }
    },
    flush(cb) {
      if (index !== count || splitter.pending > 0) {
        cb(new DecryptionError('content is truncated'));
        return;
      }
      cb();
    },
  });
}

/** Whole-buffer helpers for content that already fits in memory. */
export function encryptContent(
  key: Buffer,
  objectId: string,
  plaintext: Buffer,
  segmentBytes?: number,
): Buffer {
  const ctx: SegmentContext = {
    objectId,
    plaintextSize: plaintext.length,
    ...(segmentBytes ? { segmentBytes } : {}),
  };
  const out: Buffer[] = [];
  for (let i = 0; i < segmentCount(ctx); i++) {
    const start = i * segBytes(ctx);
    out.push(
      encryptSegment(key, ctx, i, plaintext.subarray(start, start + segmentPlainLength(ctx, i))),
    );
  }
  return Buffer.concat(out);
}

export function decryptContent(key: Buffer, ctx: SegmentContext, stored: Buffer): Buffer {
  if (stored.length !== encryptedSize(ctx))
    throw new DecryptionError('content has the wrong length');
  const out: Buffer[] = [];
  let offset = 0;
  for (let i = 0; i < segmentCount(ctx); i++) {
    const len = segmentPlainLength(ctx, i) + RECORD_OVERHEAD;
    out.push(decryptSegment(key, ctx, i, stored.subarray(offset, offset + len)));
    offset += len;
  }
  return Buffer.concat(out);
}
