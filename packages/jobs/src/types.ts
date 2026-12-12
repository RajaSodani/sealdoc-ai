/** Every kind of background job. Payloads carry ids only: never names, text or keys. */
export interface JobPayloads {
  /** Read the uploaded file and build version 1 of the document's text. */
  ingest: { documentId: string; userId: string };
  /** Re-chunk and re-embed a document after a new version was accepted. */
  reindex: { documentId: string; userId: string; versionId: string };
}

export type JobType = keyof JobPayloads;
export const JOB_TYPES = ['ingest', 'reindex'] as const satisfies readonly JobType[];

/** Attempts per job, the first included. The Cloud Tasks queue is set to the same number. */
export const MAX_ATTEMPTS = 3;

/** Header the worker reads the retry number from (0 on the first attempt), as Cloud Tasks sends it. */
export const RETRY_HEADER = 'x-cloudtasks-taskretrycount';
/** Header carrying the shared secret when JOB_AUTH=secret. */
export const SECRET_HEADER = 'x-worker-secret';

export interface EnqueueOptions {
  /** Same key, same job: a second enqueue with it is ignored where the queue supports that. */
  dedupeKey?: string;
}

export interface JobQueue {
  enqueue<T extends JobType>(
    type: T,
    payload: JobPayloads[T],
    options?: EnqueueOptions,
  ): Promise<void>;
}

/** What the worker answers. `retry` asks the queue to deliver the job again later. */
export type JobOutcome = 'done' | 'failed' | 'retry' | 'skipped';
