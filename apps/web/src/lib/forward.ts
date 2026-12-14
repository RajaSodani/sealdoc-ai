/**
 * Which headers pass between the browser and the API when the web app forwards API calls
 * (production on free hosting addresses, where the web app and the API are on different
 * sites and cookies only work if the browser sees a single site).
 */

/** Sent on to the API: what it needs to authenticate, check and read the request. */
export const REQUEST_HEADERS = [
  'accept',
  'content-type',
  'cookie',
  'if-match',
  'last-event-id',
  'origin',
  'user-agent',
  'x-csrf-token',
  'x-forwarded-for',
  'x-part-sha256',
] as const;

/** Sent back to the browser. Cookies are copied separately, one header each. */
export const RESPONSE_HEADERS = [
  'cache-control',
  'content-disposition',
  'content-type',
  'retry-after',
  'x-version-id',
  'x-version-no',
] as const;

export function pick(from: Headers, names: readonly string[]): Headers {
  const out = new Headers();
  for (const name of names) {
    const value = from.get(name);
    if (value !== null) out.set(name, value);
  }
  return out;
}

/**
 * The API address for a request path. Each segment is encoded again, so a request can
 * only ever reach a path on the configured API, never another host.
 */
export function apiTarget(base: string, segments: string[], search: string): string {
  return `${base.replace(/\/+$/, '')}/${segments.map(encodeURIComponent).join('/')}${search}`;
}
