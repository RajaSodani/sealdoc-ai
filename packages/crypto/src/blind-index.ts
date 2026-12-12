import { createHmac } from 'node:crypto';

/*
 * Blind index: keyed HMACs of normalised words, so the server can find exact keywords in a
 * user's documents without storing the words. The key is derived per user, so the same word
 * gives different tokens for different users and tokens cannot be compared across accounts.
 */

const TOKEN_HEX = 32; // 128 bits is plenty for equality lookup

export function normaliseText(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase('en-US');
}

/** Words of two or more letters or digits, in any script. */
export function words(text: string): string[] {
  return normaliseText(text).match(/[\p{L}\p{N}]{2,}/gu) ?? [];
}

export function hmacToken(key: Buffer, value: string, purpose = 'word'): string {
  return createHmac('sha256', key)
    .update(`${purpose}\u0000${value}`)
    .digest('hex')
    .slice(0, TOKEN_HEX);
}

/** Unique tokens for every word in `text`. */
export function blindIndexTokens(key: Buffer, text: string, maxTokens = 5000): string[] {
  const seen = new Set<string>();
  for (const w of words(text)) {
    if (w.length > 64) continue;
    seen.add(hmacToken(key, w));
    if (seen.size >= maxTokens) break;
  }
  return [...seen];
}

/** Tokens for a search query; a match needs every query token present. */
export function queryTokens(key: Buffer, query: string): string[] {
  return [...new Set(words(query).map((w) => hmacToken(key, w)))];
}

/** HMAC of a folder or label name, for uniqueness checks without decrypting names. */
export function nameHmac(key: Buffer, name: string): string {
  return hmacToken(key, normaliseText(name).trim(), 'name');
}

/** HMAC of a file's SHA-256, for spotting duplicate uploads per user. */
export function contentHmac(key: Buffer, sha256Hex: string): string {
  return hmacToken(key, sha256Hex.toLowerCase(), 'content');
}
