import { CloudTasksClient } from '@google-cloud/tasks';
import type { ServerEnv } from '@sealdoc/shared';
import {
  MAX_ATTEMPTS,
  RETRY_HEADER,
  SECRET_HEADER,
  type EnqueueOptions,
  type JobPayloads,
  type JobQueue,
  type JobType,
} from './types';

export interface QueuedJob<T extends JobType = JobType> {
  type: T;
  payload: JobPayloads[T];
  options: EnqueueOptions;
}

/** Keeps jobs in a list. Tests read `jobs`; nothing runs them. */
export class MemoryQueue implements JobQueue {
  readonly jobs: QueuedJob[] = [];

  enqueue<T extends JobType>(type: T, payload: JobPayloads[T], options: EnqueueOptions = {}) {
    this.jobs.push({ type, payload, options } as QueuedJob);
    return Promise.resolve();
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Local development: posts each job to the worker in the background, retrying the way
 * Cloud Tasks would. Jobs are lost if the API stops first, which is fine on a laptop.
 */
export class HttpQueue implements JobQueue {
  constructor(
    private readonly workerUrl: string,
    private readonly secret: string,
    private readonly backoffMs = [2_000, 10_000],
    private readonly onError: (err: unknown) => void = () => undefined,
  ) {}

  enqueue<T extends JobType>(type: T, payload: JobPayloads[T]): Promise<void> {
    void this.deliver(type, payload).catch(this.onError);
    return Promise.resolve();
  }

  private async deliver<T extends JobType>(type: T, payload: JobPayloads[T]) {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      try {
        const res = await fetch(new URL(`/jobs/${type}`, this.workerUrl), {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [SECRET_HEADER]: this.secret,
            [RETRY_HEADER]: String(attempt),
          },
          body: JSON.stringify(payload),
        });
        if (res.ok) return;
      } catch {
        // The worker is down or restarting: try again like Cloud Tasks would.
      }
      if (attempt < MAX_ATTEMPTS - 1) await sleep(this.backoffMs[attempt] ?? 10_000);
    }
  }
}

/** Minimal surface of the Cloud Tasks client, so tests can stand in for it. */
export interface TasksClientLike {
  createTask(request: { parent: string; task: Record<string, unknown> }): Promise<unknown>;
}

/**
 * Staging and production: one Cloud Task per job. Cloud Tasks signs each delivery with an
 * OIDC token for the invoker service account, which is the only caller the private
 * worker accepts. Retries and backoff are set on the queue itself.
 */
export class CloudTasksQueue implements JobQueue {
  constructor(
    private readonly queue: string,
    private readonly workerUrl: string,
    private readonly invokerEmail: string,
    private readonly client: TasksClientLike = new CloudTasksClient(),
  ) {}

  async enqueue<T extends JobType>(
    type: T,
    payload: JobPayloads[T],
    options: EnqueueOptions = {},
  ): Promise<void> {
    const task: Record<string, unknown> = {
      httpRequest: {
        httpMethod: 'POST',
        url: new URL(`/jobs/${type}`, this.workerUrl).toString(),
        headers: { 'Content-Type': 'application/json' },
        body: Buffer.from(JSON.stringify(payload)).toString('base64'),
        oidcToken: { serviceAccountEmail: this.invokerEmail, audience: this.workerUrl },
      },
      // Longest a single delivery may run before Cloud Tasks counts it as failed.
      dispatchDeadline: { seconds: 1800 },
    };
    if (options.dedupeKey) {
      task.name = `${this.queue}/tasks/${options.dedupeKey.replace(/[^A-Za-z0-9_-]/g, '-')}`;
    }
    try {
      await this.client.createTask({ parent: this.queue, task });
    } catch (err) {
      // ALREADY_EXISTS: the same job was queued before, which is what dedupe is for.
      if ((err as { code?: number }).code === 6) return;
      throw err;
    }
  }
}

export function queueFromEnv(
  env: Pick<
    ServerEnv,
    'JOB_QUEUE' | 'WORKER_URL' | 'WORKER_SECRET' | 'TASKS_QUEUE' | 'TASKS_INVOKER_SA'
  >,
  onError?: (err: unknown) => void,
): JobQueue {
  switch (env.JOB_QUEUE) {
    case 'memory':
      return new MemoryQueue();
    case 'cloud-tasks':
      return new CloudTasksQueue(env.TASKS_QUEUE ?? '', env.WORKER_URL, env.TASKS_INVOKER_SA ?? '');
    default:
      return new HttpQueue(env.WORKER_URL, env.WORKER_SECRET ?? '', undefined, onError);
  }
}
