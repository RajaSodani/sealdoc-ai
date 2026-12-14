import { apiTarget, pick, REQUEST_HEADERS, RESPONSE_HEADERS } from '@/lib/forward';

/**
 * Forwards /api/* to the API service, streaming both ways (uploads, live answers and
 * status events). Used when NEXT_PUBLIC_API_URL is "/api": the browser then sees one site,
 * so the API's strict same-site cookies work on any hosting address.
 */
export const dynamic = 'force-dynamic';

async function forward(request: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const base = process.env.API_INTERNAL_URL;
  if (!base) return Response.json({ error: 'api_not_configured' }, { status: 503 });
  const { path } = await ctx.params;
  const target = apiTarget(base, path, new URL(request.url).search);
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const init: RequestInit & { duplex?: 'half' } = {
    method: request.method,
    headers: pick(request.headers, REQUEST_HEADERS),
    redirect: 'manual',
    signal: request.signal,
    ...(hasBody ? { body: request.body, duplex: 'half' } : {}),
  };
  let upstream: Response;
  try {
    upstream = await fetch(target, init);
  } catch {
    return Response.json({ error: 'api_unreachable' }, { status: 502 });
  }
  const headers = pick(upstream.headers, RESPONSE_HEADERS);
  for (const cookie of upstream.headers.getSetCookie()) headers.append('set-cookie', cookie);
  // Live answers and status events must not be held back by any buffer on the way.
  headers.set('x-accel-buffering', 'no');
  return new Response(upstream.body, { status: upstream.status, headers });
}

export { forward as DELETE, forward as GET, forward as PATCH, forward as POST, forward as PUT };
