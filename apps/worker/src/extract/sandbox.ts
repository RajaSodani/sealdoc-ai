import { Worker } from 'node:worker_threads';
import {
  ExtractionError,
  type ExtractFormat,
  type Extraction,
  type ExtractionErrorCode,
} from '@sealdoc/ingest';
import { PermanentJobError } from '../jobs/errors';

export interface SandboxLimits {
  timeoutMs: number;
  maxMemoryMb: number;
}

export const DEFAULT_LIMITS: SandboxLimits = { timeoutMs: 10 * 60 * 1000, maxMemoryMb: 2048 };

type Reply<T> = { ok: true; result: T } | { ok: false; code: ExtractionErrorCode | null };

// From source (dev and tests) the thread is TypeScript and needs tsx; built, it is a sibling .js file.
const fromSource = import.meta.url.endsWith('.ts');
const THREAD_URL = new URL(fromSource ? './thread.ts' : './extract-thread.js', import.meta.url);

/**
 * Extracts text in a separate thread that is stopped when it runs too long or uses too much
 * memory. The file's bytes are copied in, so the caller can wipe its own copy.
 */
export function extractInSandbox(
  format: ExtractFormat,
  bytes: Uint8Array,
  limits: SandboxLimits = DEFAULT_LIMITS,
): Promise<Extraction> {
  return runInSandbox<Extraction>({ op: 'extract', format }, bytes, limits);
}

/** Renders PDF pages to PNG images in the sandbox, for OCR. */
export function renderInSandbox(
  bytes: Uint8Array,
  pages: number[],
  limits: SandboxLimits = { timeoutMs: 2 * 60 * 1000, maxMemoryMb: 2048 },
): Promise<{ page: number; png: Uint8Array }[]> {
  return runInSandbox({ op: 'render', pages }, bytes, limits);
}

function runInSandbox<T>(
  task: Record<string, unknown>,
  bytes: Uint8Array,
  limits: SandboxLimits,
): Promise<T> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const worker = new Worker(THREAD_URL, {
    workerData: { ...task, bytes: copy },
    transferList: [copy.buffer],
    env: {},
    execArgv: fromSource ? ['--import', 'tsx'] : [],
    resourceLimits: {
      maxOldGenerationSizeMb: limits.maxMemoryMb,
      maxYoungGenerationSizeMb: 64,
      stackSizeMb: 8,
    },
  });

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new PermanentJobError('extraction_timeout')));
    }, limits.timeoutMs);

    worker.once('message', (reply: Reply<T>) => {
      finish(() => {
        if (reply.ok) resolve(reply.result);
        else if (reply.code) reject(new ExtractionError(reply.code));
        else reject(new Error('extraction failed'));
      });
    });
    worker.once('error', (err: Error & { code?: string }) => {
      finish(() =>
        reject(
          err.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? new PermanentJobError('too_large_to_extract')
            : new Error('extraction thread failed'),
        ),
      );
    });
    worker.once('exit', (code) => {
      finish(() => reject(new Error(`extraction thread exited with ${code}`)));
    });
  });
}
