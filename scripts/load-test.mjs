#!/usr/bin/env node
/**
 * Load test: several users each upload a large file at once, then wait for processing.
 * Reports upload time, processing time and any failure. Uses throwaway accounts.
 *
 *   node scripts/load-test.mjs [--users 3] [--mb 100] [--api http://localhost:4000] [--origin http://localhost:3000]
 *
 * Against staging, registration rate limits and SIGNUP_CREDITS apply; run it off-peak.
 */
import { createHash, randomBytes } from 'node:crypto';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .reduce(
      (acc, v, i, all) => (v.startsWith('--') ? [...acc, [v.slice(2), all[i + 1]]] : acc),
      [],
    ),
);
const API = args.api ?? 'http://localhost:4000';
const ORIGIN = args.origin ?? 'http://localhost:3000';
const USERS = Number(args.users ?? 3);
const MB = Number(args.mb ?? 100);

/** Plain text that reads like a document, so extraction and chunking do real work. */
function bigText(bytes) {
  const words = [
    'tenant',
    'landlord',
    'deposit',
    'clause',
    'payment',
    'notice',
    'period',
    'agreement',
    'repair',
    'schedule',
  ];
  const parts = [];
  let size = 0;
  let n = 0;
  while (size < bytes) {
    const line = `Section ${n++}: ${Array.from({ length: 14 }, (_, i) => words[(n * 7 + i) % words.length]).join(' ')} ${randomBytes(4).toString('hex')}.\n\n`;
    parts.push(line);
    size += line.length;
  }
  return Buffer.from(parts.join('')).subarray(0, bytes);
}

async function session() {
  const email = `load.${Date.now()}.${randomBytes(3).toString('hex')}@example.com`;
  const res = await fetch(`${API}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify({ email, password: 'load test password 0123' }),
  });
  if (!res.ok) throw new Error(`register failed: ${res.status}`);
  const cookies = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const { csrfToken } = await res.json();
  return { cookies, csrf: csrfToken };
}

async function call(s, method, path, body, headers = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Cookie: s.cookies, Origin: ORIGIN, 'X-CSRF-Token': s.csrf, ...headers },
    body,
  });
  if (!res.ok && res.status !== 204)
    throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res;
}

async function waitReady(s, id, timeoutMs = 30 * 60_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await call(s, 'GET', `/documents/${id}`);
    const { document } = await res.json();
    if (document.status === 'ready') return document;
    if (document.status === 'failed')
      throw new Error(`processing failed: ${document.processing.error}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('timed out waiting for processing');
}

async function one(i, data) {
  const s = await session();
  const t0 = performance.now();
  const created = await (
    await call(
      s,
      'POST',
      '/uploads',
      JSON.stringify({ fileName: `load-${i}.txt`, sizeBytes: data.length }),
      {
        'Content-Type': 'application/json',
      },
    )
  ).json();
  for (let n = 0; n < created.partCount; n++) {
    const part = data.subarray(n * created.partBytes, (n + 1) * created.partBytes);
    await call(s, 'PUT', `/uploads/${created.uploadId}/parts/${n}`, part, {
      'Content-Type': 'application/octet-stream',
      'X-Part-SHA256': createHash('sha256').update(part).digest('hex'),
    });
  }
  await call(
    s,
    'POST',
    `/uploads/${created.uploadId}/complete`,
    JSON.stringify({ sha256: createHash('sha256').update(data).digest('hex') }),
    {
      'Content-Type': 'application/json',
    },
  );
  const t1 = performance.now();
  const doc = await waitReady(s, created.uploadId);
  const t2 = performance.now();
  return {
    user: i,
    uploadSeconds: ((t1 - t0) / 1000).toFixed(1),
    processSeconds: ((t2 - t1) / 1000).toFixed(1),
    status: doc.status,
  };
}

const data = bigText(MB * 1024 * 1024);
console.log(`${USERS} users, ${MB} MB each, against ${API}`);
const results = await Promise.allSettled(Array.from({ length: USERS }, (_, i) => one(i, data)));
let failed = 0;
for (const r of results) {
  if (r.status === 'fulfilled') console.log(r.value);
  else {
    failed++;
    console.log({ error: r.reason.message });
  }
}
process.exit(failed ? 1 : 0);
