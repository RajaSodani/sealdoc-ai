/**
 * Bytes as they arrive from MongoDB (a BSON `Binary`) or from Node (a Buffer / Uint8Array).
 * Kept structural so this package does not depend on the MongoDB driver.
 */
export type BytesLike = Uint8Array | { buffer: Uint8Array; length(): number };

export function toBuffer(value: BytesLike): Buffer {
  if (value instanceof Uint8Array)
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return Buffer.from(value.buffer.buffer, value.buffer.byteOffset, value.length());
}

/** Overwrites key material once it is no longer needed. */
export function wipe(...buffers: (Buffer | undefined)[]): void {
  for (const b of buffers) b?.fill(0);
}

export class DecryptionError extends Error {
  constructor(reason = 'data was tampered with or the wrong key was used') {
    super(`Decryption failed: ${reason}`);
    this.name = 'DecryptionError';
  }
}
