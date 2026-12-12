import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  CloudTasksQueue,
  HttpQueue,
  MemoryQueue,
  OidcAuthenticator,
  RETRY_HEADER,
  SECRET_HEADER,
  SecretAuthenticator,
  type IdTokenVerifier,
} from './index';

const payload = { documentId: 'd'.repeat(24), userId: 'u'.repeat(24) };

describe('queues', () => {
  it('memory queue records jobs', async () => {
    const q = new MemoryQueue();
    await q.enqueue('ingest', payload);
    expect(q.jobs).toEqual([{ type: 'ingest', payload, options: {} }]);
  });

  it('http queue retries with the retry count header until the worker accepts', async () => {
    const seen: IncomingHttpHeaders[] = [];
    const server = createServer((req, res) => {
      seen.push(req.headers);
      res.statusCode = seen.length < 3 ? 503 : 200;
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    const q = new HttpQueue(`http://127.0.0.1:${port}`, 's'.repeat(32), [5, 5]);
    await q.enqueue('ingest', payload);
    for (let i = 0; i < 100 && seen.length < 3; i += 1) await new Promise((r) => setTimeout(r, 10));
    server.close();
    expect(seen.map((h) => h[RETRY_HEADER])).toEqual(['0', '1', '2']);
    expect(seen[0]?.[SECRET_HEADER]).toBe('s'.repeat(32));
  });

  it('cloud tasks queue sends an OIDC-signed task with ids only, and ignores duplicates', async () => {
    const requests: { parent: string; task: Record<string, unknown> }[] = [];
    let fail = false;
    const client = {
      createTask(request: { parent: string; task: Record<string, unknown> }) {
        requests.push(request);
        if (fail) return Promise.reject(Object.assign(new Error('exists'), { code: 6 }));
        return Promise.resolve([{}]);
      },
    };
    const queue = 'projects/p/locations/l/queues/ingest';
    const q = new CloudTasksQueue(
      queue,
      'https://worker.example',
      'tasks@p.iam.gserviceaccount.com',
      client,
    );
    await q.enqueue('ingest', payload, { dedupeKey: 'ingest:abc' });
    fail = true;
    await q.enqueue('ingest', payload, { dedupeKey: 'ingest:abc' });
    const task = requests[0]?.task as { name: string; httpRequest: Record<string, unknown> };
    expect(task.name).toBe(`${queue}/tasks/ingest-abc`);
    expect(task.httpRequest).toMatchObject({
      url: 'https://worker.example/jobs/ingest',
      oidcToken: {
        serviceAccountEmail: 'tasks@p.iam.gserviceaccount.com',
        audience: 'https://worker.example',
      },
    });
    const body = JSON.parse(Buffer.from(task.httpRequest.body as string, 'base64').toString());
    expect(body).toEqual(payload);
  });
});

describe('worker authentication', () => {
  it('shared secret must match exactly', async () => {
    const auth = new SecretAuthenticator('x'.repeat(32));
    expect(await auth.verify({ [SECRET_HEADER]: 'x'.repeat(32) })).toBe(true);
    expect(await auth.verify({ [SECRET_HEADER]: 'x'.repeat(31) })).toBe(false);
    expect(await auth.verify({})).toBe(false);
  });

  it('OIDC needs a valid token from the invoker account', async () => {
    const verifier: IdTokenVerifier = {
      verifyIdToken: ({ idToken, audience }) => {
        if (idToken === 'bad' || audience !== 'https://worker')
          return Promise.reject(new Error('bad'));
        const email = idToken === 'other' ? 'someone@else.com' : 'tasks@p.iam.gserviceaccount.com';
        return Promise.resolve({ getPayload: () => ({ email, email_verified: true }) });
      },
    };
    const auth = new OidcAuthenticator(
      'https://worker',
      'tasks@p.iam.gserviceaccount.com',
      verifier,
    );
    expect(await auth.verify({ authorization: 'Bearer good' })).toBe(true);
    expect(await auth.verify({ authorization: 'Bearer other' })).toBe(false);
    expect(await auth.verify({ authorization: 'Bearer bad' })).toBe(false);
    expect(await auth.verify({})).toBe(false);
  });
});
