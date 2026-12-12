/**
 * Runs inside a worker thread with its own memory limit and no environment variables:
 * a hostile file can at worst exhaust this thread, never read the process's secrets.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { ExtractionError, extract, renderPdfPages, type ExtractFormat } from '@sealdoc/ingest';

type Task =
  | { op: 'extract'; format: ExtractFormat; bytes: Uint8Array }
  | { op: 'render'; bytes: Uint8Array; pages: number[] };

const task = workerData as Task;

const work: Promise<unknown> =
  task.op === 'render' ? renderPdfPages(task.bytes, task.pages) : extract(task.format, task.bytes);

work.then(
  (result) => parentPort?.postMessage({ ok: true, result }),
  (err: unknown) =>
    parentPort?.postMessage({ ok: false, code: err instanceof ExtractionError ? err.code : null }),
);
